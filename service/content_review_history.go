package service

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/klauspost/compress/zstd"
	"github.com/tidwall/gjson"
)

const (
	minHistoryBytes = 16 << 10
	maxHistoryBytes = 1 << 20
)

// Large common history is usually written once and read many times. Keep
// the existing gzip format for standalone requests and use bounded zstd
// frames for new shared blocks. Both codecs are initialized on first use.
var historyEncoder = sync.OnceValues(func() (*zstd.Encoder, error) {
	return zstd.NewWriter(nil, zstd.WithEncoderConcurrency(2), zstd.WithWindowSize(maxHistoryBytes))
})
var historyDecoder = sync.OnceValues(func() (*zstd.Decoder, error) {
	return zstd.NewReader(nil, zstd.WithDecoderConcurrency(2), zstd.WithDecoderMaxMemory(maxHistoryBytes), zstd.WithDecoderMaxWindow(maxHistoryBytes), zstd.WithDecodeAllCapLimit(true))
})

// Use only exact byte ranges of the conversation array. Offsets before
// the array (e.g. a model switch), appends, concurrent turns and edits
// must not affect previously stored snapshots. No session identifier or
// dependency on a previous request is needed to reconstruct a body.
func (a *reviewArchive) splitHistory(r *model.ContentReview, body []byte) ([]byte, map[string][]byte) {
	if len(body) < minHistoryBytes || (r.MediaType != "" && !strings.Contains(r.MediaType, "json")) || r.UserID <= 0 {
		return body, nil
	}
	var offset, length int
	for _, path := range []string{"input", "messages", "contents", "response.input"} {
		history := gjson.GetBytes(body, path)
		if history.IsArray() && history.Index > 0 && len(history.Raw) >= minHistoryBytes+2 {
			offset, length = history.Index+1, len(history.Raw)-2
			break
		}
	}
	if length == 0 || offset+length > len(body) {
		return body, nil
	}
	blocks := map[string][]byte{}
	mac := hmac.New(sha256.New, a.markerKey)
	scope := []byte(fmt.Sprintf("history/v1/%d/", r.UserID))
	shared := 0
	for length-shared >= minHistoryBytes && len(r.History) < 512 {
		// Small, stable prefixes can be shared early. After 1 MiB, use
		// larger blocks to keep the file count bounded for inline media.
		n := min(max(shared, minHistoryBytes), 128<<10)
		if shared >= maxHistoryBytes {
			n = maxHistoryBytes
		}
		// Fill the end with powers of two. Appending 16 KiB to a
		// 896 KiB tail can then reuse its 512, 256 and 128 KiB blocks.
		// Only the final sub-16 KiB fragment stays in the private file.
		for n > length-shared {
			n /= 2
		}
		chunk := body[offset+shared : offset+shared+n]
		mac.Reset()
		mac.Write(scope)
		mac.Write(chunk)
		id := hex.EncodeToString(mac.Sum(nil))
		blocks[id] = chunk
		r.History = append(r.History, id)
		shared += n
	}
	// Preserve byte spelling, whitespace, escaping and numeric precision on
	// either side. The position and ordered manifest are authenticated.
	private := make([]byte, 8, len(body)-shared+8)
	binary.BigEndian.PutUint64(private, uint64(offset))
	private = append(private, body[:offset]...)
	private = append(private, body[offset+shared:]...)
	return private, blocks
}

func reviewBlockPath(id string) (string, error) {
	if len(id) != 64 || strings.Trim(id, "0123456789abcdef") != "" {
		return "", errors.New("invalid review block name")
	}
	return filepath.Join("history", id[:2], id+".bin"), nil
}

func reviewBlockBinding(userID int, id string) []byte {
	return []byte(fmt.Sprintf("history/%d/%s", userID, id))
}

// The block's reference is locked while this function runs. A zero-ref
// file may be left by an interrupted cleanup; publish a complete replacement.
func (a *reviewArchive) writeHistoryBlock(userID int, id string, plain []byte) (int64, error) {
	if len(plain) == 0 {
		return 0, errors.New("missing review history data")
	}
	path, err := reviewBlockPath(id)
	if err != nil {
		return 0, err
	}
	encoder, err := historyEncoder()
	if err != nil {
		return 0, err
	}
	compressed := encoder.EncodeAll(plain, nil)
	encrypted := a.aead.Seal(compressed[:0], nil, compressed, reviewBlockBinding(userID, id))
	root, err := os.OpenRoot(a.dir)
	if err != nil {
		return 0, err
	}
	defer root.Close()
	if err = root.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return 0, err
	}
	temp := path + "." + common.GetUUID() + ".tmp"
	f, err := root.OpenFile(temp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return 0, err
	}
	_, writeErr := f.Write(encrypted)
	if err = errors.Join(writeErr, f.Close()); err == nil {
		err = root.Rename(temp, path)
	}
	if err != nil {
		_ = root.Remove(temp)
		return 0, err
	}
	return int64(len(encrypted)), nil
}

func (a *reviewArchive) restoreHistory(r *model.ContentReview, private []byte) ([]byte, error) {
	if len(private) < 8 {
		return nil, io.ErrUnexpectedEOF
	}
	offset := int(binary.BigEndian.Uint64(private[:8]))
	private = private[8:]
	if offset < 0 || offset > len(private) || int64(len(private)) >= r.Size {
		return nil, io.ErrUnexpectedEOF
	}
	root, err := os.OpenRoot(a.dir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	decoder, err := historyDecoder()
	if err != nil {
		return nil, err
	}
	body := make([]byte, 0, r.Size)
	body = append(body, private[:offset]...)
	remaining := r.Size - int64(len(private))
	for _, id := range r.History {
		path, err := reviewBlockPath(id)
		if err != nil {
			return nil, err
		}
		block, err := root.ReadFile(path)
		if err != nil {
			return nil, err
		}
		compressed, err := a.aead.Open(block[:0], nil, block, reviewBlockBinding(r.UserID, id))
		if err != nil {
			return nil, err
		}
		limit := min(remaining, maxHistoryBytes)
		// Decode directly into this request's bounded output buffer.
		start := len(body)
		part, err := decoder.DecodeAll(compressed, body[start:start:start+int(limit)])
		if err != nil {
			return nil, err
		}
		if len(part) == 0 || int64(len(part)) > limit {
			return nil, io.ErrUnexpectedEOF
		}
		body = append(body, part...)
		remaining -= int64(len(part))
	}
	if remaining != 0 {
		return nil, io.ErrUnexpectedEOF
	}
	return append(body, private[offset:]...), nil
}
