package service

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/model"
)

// The archive is outside the web root. A separate random key stays on the
// persistent volume, never in options, a database dump or an API response.
type reviewArchive struct {
	dir       string
	id        string
	aead      cipher.AEAD
	markerKey []byte
}

func reviewDirectory() string {
	if dir := os.Getenv("CONTENT_REVIEW_DIR"); dir != "" {
		return dir
	}
	if info, err := os.Stat("/data"); err == nil && info.IsDir() {
		return filepath.Join("/data", "content-review")
	}
	return filepath.Join("data", "content-review")
}

func openReviewArchive(dir, expectedID string) (*reviewArchive, error) {
	keyPath := filepath.Join(dir, ".archive-key")
	key, err := os.ReadFile(keyPath)
	if expectedID == "" && errors.Is(err, os.ErrNotExist) {
		if err := os.MkdirAll(dir, 0700); err != nil {
			return nil, err
		}
		// Publish a fully written key without replacing one created by a peer.
		f, e := os.CreateTemp(dir, ".key-*")
		if e != nil {
			return nil, e
		}
		defer os.Remove(f.Name())
		generated := make([]byte, 64)
		rand.Read(generated)
		_, e = f.Write(generated)
		closeErr := f.Close()
		if e != nil {
			return nil, e
		}
		if closeErr != nil {
			return nil, closeErr
		}
		if e = os.Link(f.Name(), keyPath); e != nil && !errors.Is(e, os.ErrExist) {
			return nil, e
		}
		key, err = os.ReadFile(keyPath)
	}
	if err != nil {
		return nil, err
	}
	// Never replace a lost key or purge the index from a node whose
	// shared volume is missing or points to a different deployment.
	id := fmt.Sprintf("%x", sha256.Sum256(key))
	if len(key) != 64 || (expectedID != "" && id != expectedID) {
		return nil, errors.New("invalid content review archive key")
	}
	block, err := aes.NewCipher(key[:32])
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil {
		return nil, err
	}
	return &reviewArchive{dir: dir, id: id, aead: aead, markerKey: key[32:]}, nil
}

func (a *reviewArchive) seal(secret, binding string) string {
	return base64.RawStdEncoding.EncodeToString(a.aead.Seal(nil, nil, []byte(secret), []byte(binding)))
}

func (a *reviewArchive) open(encoded, binding string) (string, error) {
	if encoded == "" {
		return "", nil
	}
	data, err := base64.RawStdEncoding.DecodeString(encoded)
	if err != nil {
		return "", err
	}
	plain, err := a.aead.Open(nil, nil, data, []byte(binding))
	return string(plain), err
}

func (a *reviewArchive) path(r *model.ContentReview) string {
	return filepath.Join(a.dir, relativeReviewPath(r))
}

func relativeReviewPath(r *model.ContentReview) string {
	digest := fmt.Sprintf("%x", sha256.Sum256([]byte(r.RequestID)))
	day := time.Unix(r.CreatedAt, 0).UTC().Format("20060102")
	return filepath.Join(day, digest[:2], digest+".bin")
}

func reviewBinding(r *model.ContentReview) []byte {
	return []byte(fmt.Sprintf("body/%s/%d/%d/%d/%s", r.RequestID, r.UserID, r.CreatedAt, r.Size, r.MediaType))
}

var reviewCompressors = sync.Pool{New: func() any {
	writer, _ := gzip.NewWriterLevel(io.Discard, gzip.BestSpeed)
	return writer
}}

func (a *reviewArchive) save(r *model.ContentReview, body []byte) error {
	r.Size = int64(len(body))
	var buf bytes.Buffer
	z := reviewCompressors.Get().(*gzip.Writer)
	z.Reset(&buf)
	if _, err := z.Write(body); err != nil {
		return err
	}
	if err := z.Close(); err != nil {
		return err
	}
	z.Reset(io.Discard)
	reviewCompressors.Put(z)
	encrypted := a.aead.Seal(buf.Bytes()[:0], nil, buf.Bytes(), reviewBinding(r))
	path := a.path(r)
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	// Only a committed index entry publishes a file to readers and AI workers.
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	_, writeErr := f.Write(encrypted)
	if err = errors.Join(writeErr, f.Close()); err == nil {
		r.StoredAt = time.Now().UnixMicro()
		r.StoredBytes = int64(len(encrypted))
		err = model.DB.Create(r).Error
	}
	if err != nil {
		_ = os.Remove(path)
	}
	return err
}

func (a *reviewArchive) read(r *model.ContentReview) ([]byte, error) {
	encrypted, err := os.ReadFile(a.path(r))
	if err != nil {
		return nil, err
	}
	compressed, err := a.aead.Open(encrypted[:0], nil, encrypted, reviewBinding(r))
	if err != nil {
		return nil, err
	}
	z, err := gzip.NewReader(bytes.NewReader(compressed))
	if err != nil {
		return nil, err
	}
	defer z.Close()
	var body bytes.Buffer
	body.Grow(int(r.Size) + bytes.MinRead)
	if _, err = body.ReadFrom(io.LimitReader(z, r.Size+1)); err != nil {
		return nil, err
	}
	if int64(body.Len()) != r.Size {
		return nil, io.ErrUnexpectedEOF
	}
	return body.Bytes(), nil
}

const reviewPurgeBatch = 400

type reviewRetentionCutoff struct {
	expiredBefore int64
	storedThrough int64
}

// Expiration and a manual clear share the same file ownership checks. Never
// remove the archive root, the encryption key, or unindexed files.
func (a *reviewArchive) purge(ctx context.Context, cutoff reviewRetentionCutoff) (int, error) {
	condition, order, before := "created_at <= ?", "created_at", cutoff.expiredBefore
	if cutoff.storedThrough > 0 {
		condition, order, before = "stored_at <= ?", "stored_at", cutoff.storedThrough
	}
	var expired []model.ContentReview
	err := model.DB.WithContext(ctx).Select("request_id", "created_at").Where(condition, before).Order(order).Limit(reviewPurgeBatch).Find(&expired).Error
	if err != nil || len(expired) == 0 {
		return 0, err
	}
	root, err := os.OpenRoot(a.dir)
	if err != nil {
		return 0, err
	}
	defer root.Close()
	key, err := root.ReadFile(".archive-key")
	if err != nil || fmt.Sprintf("%x", sha256.Sum256(key)) != a.id {
		return 0, errors.New("content review volume unavailable")
	}
	dirs := map[string]bool{}
	ids := make([]string, 0, len(expired))
	var firstErr error
	today := time.Now().UTC().Format("20060102")
	for i := range expired {
		if err := ctx.Err(); err != nil {
			return 0, err
		}
		name := relativeReviewPath(&expired[i])
		if err := root.Remove(name); err != nil && !errors.Is(err, os.ErrNotExist) {
			if firstErr == nil {
				firstErr = err
			}
			continue
		}
		dir := filepath.Dir(name)
		// A writer may already have created today's directory for its next file.
		if filepath.Dir(dir) < today {
			dirs[dir] = true
		}
		ids = append(ids, expired[i].RequestID)
	}
	var removed int64
	if len(ids) > 0 {
		result := model.DB.WithContext(ctx).Where("request_id IN ?", ids).Where(condition, before).Delete(&model.ContentReview{})
		if result.Error != nil {
			return 0, result.Error
		}
		removed = result.RowsAffected
	}
	for dir := range dirs {
		_ = root.Remove(dir)
		_ = root.Remove(filepath.Dir(dir))
	}
	return int(removed), firstErr
}
