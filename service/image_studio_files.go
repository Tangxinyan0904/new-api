package service

import (
	"bytes"
	"context"
	"encoding/base64"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/constant"
	"github.com/tidwall/gjson"
)

// Result links can point to arbitrary CDNs. Resolve and pin their public
// addresses locally, independently of the proxy for configured API origins.
var studioFileClient = sync.OnceValues(func() (*http.Client, error) { return newImageKeyHTTPClient("") })

// InlineStudioImageResult materializes URL-only generation replies before a
// CDN can expire the link. The client only negotiates the representation;
// every URL comes from an upstream generation result.
func InlineStudioImageResult(ctx context.Context, data []byte) []byte {
	if !bytes.Contains(data, []byte(`"url"`)) {
		return data
	}
	client, err := studioFileClient()
	if err != nil {
		return data
	}
	// Reuse verified TLS and the studio's public-only, address-pinned egress.
	// Each GET starts without any credentials from the generation request.
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	limit := min(64, constant.MaxFileDownloadMB)
	if limit <= 0 {
		return data
	}
	downloads := &http.Client{
		Transport: client.Transport,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) > 3 || !studioImageDownloadURL(req.URL) {
				return http.ErrUseLastResponse
			}
			req.Header.Del("Referer")
			return nil
		},
	}
	return inlineStudioImageResult(ctx, data, downloads.Do, int64(limit)<<20)
}

func studioImageDownloadURL(u *url.URL) bool {
	return u.Scheme == "https" && u.Hostname() != "" && u.User == nil && u.Fragment == "" && (u.Port() == "" || u.Port() == "443")
}

func inlineStudioImageResult(ctx context.Context, data []byte, fetch func(*http.Request) (*http.Response, error), budget int64) []byte {
	if !gjson.ValidBytes(data) {
		return data
	}
	items := gjson.GetBytes(data, "data")
	var links []gjson.Result
	collect := func(item gjson.Result) {
		raw := item.Get("url")
		if raw.Type == gjson.String && strings.HasPrefix(raw.Str, "https://") && item.Get("b64_json").String() == "" {
			links = append(links, raw)
		}
	}
	if items.IsArray() {
		items.ForEach(func(_, value gjson.Result) bool {
			collect(value)
			return len(links) < 10
		})
	} else if items.IsObject() {
		collect(items)
	}
	var output bytes.Buffer
	written := 0
	for _, link := range links {
		if ctx.Err() != nil || budget <= 0 {
			break
		}
		u, err := url.Parse(link.Str)
		if err != nil || !studioImageDownloadURL(u) {
			continue
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
		if err != nil {
			continue
		}
		resp, err := fetch(req)
		if err != nil {
			continue
		}
		if resp.StatusCode != http.StatusOK || resp.ContentLength > budget {
			resp.Body.Close()
			continue
		}
		file, err := io.ReadAll(io.LimitReader(resp.Body, budget+1))
		resp.Body.Close()
		budget -= int64(len(file))
		if err != nil || budget < 0 {
			continue
		}
		mime := http.DetectContentType(file)
		switch mime {
		case "image/png", "image/jpeg", "image/gif", "image/webp":
			// Only replace this JSON string. Even mixed batches retain the
			// original metadata and existing base64 without re-encoding them.
			output.Write(data[written:link.Index])
			output.WriteString(`"data:` + mime + ";base64,")
			encoder := base64.NewEncoder(base64.StdEncoding, &output)
			_, _ = encoder.Write(file)
			_ = encoder.Close()
			output.WriteByte('"')
			written = link.Index + len(link.Raw)
		}
	}
	if written == 0 {
		return data
	}
	output.Write(data[written:])
	return output.Bytes()
}
