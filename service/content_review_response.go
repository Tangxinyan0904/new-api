package service

import (
	"bytes"
	"fmt"
	"mime"
	"net/http"
	"os"
	"strconv"
	"sync"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/gin-gonic/gin"
)

// Small replies stay in memory. A slow or very large stream must not pin
// its entire output in RAM while other clients are still generating.
const (
	reviewSpillBlock = 512 << 10
	maxReviewReply   = 128 << 20
)

// ReviewResponse is the payload delivered by the gateway, after any
// translation and filtering. No response headers or upstream credentials.
type ReviewResponse struct {
	Status    int    `json:"status"`
	MediaType string `json:"media_type"`
	Partial   bool   `json:"partial"`
	Body      []byte `json:"-"`
}

type reviewReplyBuffer struct {
	response     ReviewResponse
	file         *os.File
	blocks       int
	tail         []byte
	disconnected bool
}

func (b *reviewReplyBuffer) size() int64 {
	return int64(b.blocks*reviewSpillBlock + len(b.tail))
}

func (b *reviewReplyBuffer) close() {
	if b.file != nil {
		_ = b.file.Close()
		_ = os.Remove(b.file.Name())
		b.file = nil
	}
}

// Only encrypted full blocks enter the temporary cache. Bind each one
// to this request and its position. The final tail stays with the job.
func (b *reviewReplyBuffer) appendData(archive *reviewArchive, id string, data []byte) {
	if b.response.Partial {
		return
	}
	for len(data) > 0 {
		if b.size() >= maxReviewReply {
			b.response.Partial = true
			return
		}
		if len(b.tail) == reviewSpillBlock {
			if b.file == nil {
				_, f, err := common.CreateDiskCacheFile(common.DiskCacheTypeBody)
				if err != nil {
					b.response.Partial = true
					return
				}
				b.file = f
			}
			block := archive.aead.Seal(nil, nil, b.tail, []byte(fmt.Sprintf("reply-temp/%s/%d", id, b.blocks)))
			if _, err := b.file.Write(block); err != nil {
				b.response.Partial = true
				return
			}
			b.blocks++
			b.tail = b.tail[:0]
		}
		take := min(len(data), reviewSpillBlock-len(b.tail))
		b.tail = append(b.tail, data[:take]...)
		data = data[take:]
	}
}

// Reassemble off the relay path. Even a failed temporary read must not
// discard the associated request or turn a partial reply into a full one.
func (b *reviewReplyBuffer) finish(a *reviewArchive, id string) *ReviewResponse {
	response := b.response
	body := b.tail
	if b.blocks > 0 {
		body = make([]byte, 0, b.size())
		block := make([]byte, reviewSpillBlock+a.aead.Overhead())
		for i := range b.blocks {
			if _, err := b.file.ReadAt(block, int64(i*len(block))); err != nil {
				response.Partial = true
				break
			}
			chunk, err := a.aead.Open(block[:0], nil, block, []byte(fmt.Sprintf("reply-temp/%s/%d", id, i)))
			if err != nil {
				response.Partial = true
				break
			}
			body = append(body, chunk...)
		}
		if len(body) == b.blocks*reviewSpillBlock {
			body = append(body, b.tail...)
		}
	}
	response.Body = body
	response.sanitize(b.disconnected)
	return &response
}

type reviewResponseWriter struct {
	gin.ResponseWriter
	mu     sync.Mutex
	ctx    *gin.Context
	policy *reviewPolicy
	id     string
	buffer *reviewReplyBuffer
}

func (w *reviewResponseWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

func (w *reviewResponseWriter) Write(data []byte) (int, error) {
	n, err := w.ResponseWriter.Write(data)
	w.keep(data[:n], err != nil || n != len(data))
	return n, err
}
func (w *reviewResponseWriter) WriteString(text string) (int, error) {
	n, err := w.ResponseWriter.WriteString(text)
	w.keep([]byte(text[:n]), err != nil || n != len(text))
	return n, err
}

func reviewModelName(c *gin.Context) string {
	if name := c.GetString(ReviewModelKey); name != "" {
		return name
	}
	if name := common.GetContextKeyString(c, constant.ContextKeyOriginalModel); name != "" {
		return name
	}
	return c.GetString("resolved_task_model")
}

func (w *reviewResponseWriter) keep(data []byte, failed bool) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.buffer == nil {
		return
	}
	if w.buffer.size() == 0 && !w.policy.IncludesModel(reviewModelName(w.ctx)) {
		return
	}
	w.buffer.appendData(w.policy.archive, w.id, data)
	if failed {
		w.buffer.response.Partial = true
	}
}

func (w *reviewResponseWriter) detach() *reviewReplyBuffer {
	w.mu.Lock()
	defer w.mu.Unlock()
	b := w.buffer
	w.buffer = nil
	b.response.Status = w.Status()
	if b.response.MediaType == "" {
		typ, _, _ := mime.ParseMediaType(w.Header().Get("Content-Type"))
		if len(typ) > 128 {
			typ = ""
		}
		b.response.MediaType = typ
	}
	// Clients may close a connection after reading every byte but before
	// accounting finishes. Defer the protocol-specific check to the worker.
	b.disconnected = w.ctx.Request.Context().Err() != nil
	if size, err := strconv.ParseInt(w.Header().Get("Content-Length"), 10, 64); err == nil && size >= 0 && size == b.size() {
		b.disconnected = false
	}
	w.ctx = nil
	return b
}

// Responses WebSocket uses a fresh middleware context for each create
// event, but sends the reply over the socket instead of c.Writer. Frame
// its public JSON events as SSE so the same reader can display both.
func ReviewSocketRecorder(c *gin.Context, modelName string) func([]byte) {
	w, ok := c.Writer.(*reviewResponseWriter)
	if !ok {
		return nil
	}
	c.Set(ReviewModelKey, modelName)
	if !w.policy.IncludesModel(modelName) {
		return nil
	}
	w.buffer.response.MediaType = "text/event-stream"
	return func(event []byte) {
		if event == nil {
			w.keep(nil, true)
			return
		}
		for line := range bytes.Lines(bytes.TrimRight(event, "\r\n")) {
			w.keep([]byte("data: "), false)
			w.keep(bytes.TrimRight(line, "\r\n"), false)
			w.keep([]byte("\n"), false)
		}
		w.keep([]byte("\n"), false)
	}
}
