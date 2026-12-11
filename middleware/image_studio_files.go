package middleware

import (
	"bytes"
	"io"
	"net/http"
	"strconv"

	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
)

// StudioImageFiles only negotiates the console response. Providers still see
// an ordinary image generation request even when they do not support b64_json.
func StudioImageFiles(c *gin.Context) {
	if c.FullPath() == "/v1/images/edits" || c.GetHeader("Accept") != "application/json; studio-images=inline" {
		c.Next()
		return
	}
	c.Request.Header.Set("Accept", "application/json")
	writer := c.Writer
	c.Writer = &studioImageFileWriter{writer, func(data []byte) []byte {
		return service.InlineStudioImageResult(c.Request.Context(), data)
	}}
	defer func() { c.Writer = writer }()
	c.Next()
}

type studioImageFileWriter struct {
	gin.ResponseWriter
	inline func([]byte) []byte
}

func (w *studioImageFileWriter) Write(p []byte) (int, error) {
	if w.Status() == http.StatusOK &&
		(!w.Written() || w.Header().Get("Content-Length") == "") && bytes.HasPrefix(bytes.TrimSpace(p), []byte("{")) {
		out := w.inline(p)
		if len(out) != len(p) || !bytes.Equal(out, p) {
			if !w.Written() {
				w.Header().Set("Content-Length", strconv.Itoa(len(out)))
				w.Header().Del("ETag")
			}
			n, err := w.ResponseWriter.Write(out)
			if err == nil && n != len(out) {
				err = io.ErrShortWrite
			}
			if err != nil {
				return 0, err
			}
			return len(p), nil
		}
	}
	return w.ResponseWriter.Write(p)
}
