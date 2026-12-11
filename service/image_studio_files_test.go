package service

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"
)

func TestInlineStudioImageResult(t *testing.T) {
	body := []byte(`{"data":[{"url":"https://cdn.example/image?sig=private"},{"url":"https://cdn.example/gone"},{"b64_json":"existing"}],"usage":{"images":2}}`)
	var paths []string
	fetch := func(r *http.Request) (*http.Response, error) {
		require.Equal(t, http.MethodGet, r.Method)
		require.Empty(t, r.Header.Get("Authorization"))
		require.Empty(t, r.Header.Get("Cookie"))
		paths = append(paths, r.URL.Path)
		status := http.StatusOK
		if r.URL.Path == "/gone" {
			status = http.StatusGone
		}
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader("GIF89a\x01\x00\x01\x00"))}, nil
	}
	result := inlineStudioImageResult(context.Background(), body, fetch, 1024)
	require.Equal(t, []string{"/image", "/gone"}, paths)
	require.Equal(t, "data:image/gif;base64,R0lGODlhAQABAA==", gjson.GetBytes(result, "data.0.url").String())
	require.Equal(t, "https://cdn.example/gone", gjson.GetBytes(result, "data.1.url").String())
	require.Equal(t, "existing", gjson.GetBytes(result, "data.2.b64_json").String())
	require.Equal(t, int64(2), gjson.GetBytes(result, "usage.images").Int())
	require.Equal(t, body, inlineStudioImageResult(context.Background(), body, fetch, 3))
	object := []byte(`{"data":{"url":"https://cdn.example/image"},"created":123}`)
	require.JSONEq(t, `{"data":{"url":"data:image/gif;base64,R0lGODlhAQABAA=="},"created":123}`,
		string(inlineStudioImageResult(context.Background(), object, fetch, 1024)))
	batch := []byte(`{"data":[{"url":"https://cdn.example/one"},{"url":"https://cdn.example/two"}]}`)
	require.JSONEq(t, `{"data":[{"url":"data:image/gif;base64,R0lGODlhAQABAA=="},{"url":"data:image/gif;base64,R0lGODlhAQABAA=="}]}`,
		string(inlineStudioImageResult(context.Background(), batch, fetch, 1024)))
}
