package service

import (
	"bytes"
	"context"
	"crypto/tls"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
)

var (
	errImageKeyAddress = common.NewMessage("This API address is not enabled for image generation.")
	errImageKeyConnect = common.NewMessage("Could not reach the selected image API.")
	errImageKeyResult  = common.NewMessage("The selected API address did not return an image API response.")
)

func IsGeminiStudioModel(model string) bool {
	if OpenDesignModel(model) != "" {
		return false
	}
	name := strings.ToLower(model)
	return strings.Contains(name, "gemini") || strings.Contains(name, "banana")
}

func imageKeyTarget(base, model string) (string, error) {
	base = strings.TrimSpace(base)
	if imageStudioRouteOrigin(base) == "" {
		return "", errImageKeyAddress
	}
	u, err := url.Parse(base)
	if err != nil {
		return "", errImageKeyAddress
	}
	for segment := range strings.SplitSeq(u.EscapedPath(), "/") {
		decoded, err := url.PathUnescape(segment)
		if err != nil || decoded == "." || decoded == ".." || strings.ContainsAny(decoded, "\\/") {
			return "", errImageKeyAddress
		}
	}
	base = strings.TrimSuffix(strings.TrimRight(base, "/"), "/v1")
	if IsGeminiStudioModel(model) {
		return base + "/v1beta/models/" + url.PathEscape(model) + ":generateContent", nil
	}
	return base + "/v1/images/generations", nil
}

// Unlike administrator-managed channel transports, a console credential must
// always use verified TLS and a public destination, even if the global fetch
// policy otherwise permits private addresses or skips DNS address filtering.
func imageKeyProtection() (*common.SSRFProtection, bool, error) {
	common.OptionMapRWMutex.RLock()
	defer common.OptionMapRWMutex.RUnlock()
	p, _, err := currentFetchProtection()
	if err != nil {
		return nil, true, err
	}
	if p == nil {
		p = &common.SSRFProtection{}
	}
	p.AllowPrivateIp = false
	p.ApplyIPFilterForDomain = true
	return p, true, nil
}

var imageKeyHTTPClient = sync.OnceValues(func() (*http.Client, error) {
	return newImageKeyHTTPClient(os.Getenv("IMAGE_STUDIO_EGRESS_PROXY"))
})

func newImageKeyHTTPClient(proxySetting string) (*http.Client, error) {
	var proxy *url.URL
	var err error
	if proxySetting != "" {
		proxy, err = url.Parse(proxySetting)
		if err != nil || (proxy.Scheme != "http" && proxy.Scheme != "https") || proxy.Hostname() == "" || proxy.User != nil || proxy.RawQuery != "" || proxy.Fragment != "" || (proxy.Path != "" && proxy.Path != "/") {
			return nil, errImageKeyConnect
		}
	}
	netDial := &net.Dialer{Timeout: 20 * time.Second, KeepAlive: 30 * time.Second}
	dial := netDial.DialContext
	if proxy == nil {
		dial = (&protectedFetchDialer{resolver: net.DefaultResolver, dialContext: dial, getProtection: imageKeyProtection}).DialContext
	}
	transport := &http.Transport{
		Proxy: func(req *http.Request) (*url.URL, error) {
			p, _, err := imageKeyProtection()
			if err != nil {
				return nil, errImageKeyAddress
			}
			host := req.URL.Hostname()
			port := 443
			if req.URL.Port() != "" {
				port, err = strconv.Atoi(req.URL.Port())
				if err != nil {
					return nil, errImageKeyAddress
				}
			}
			if err = p.ValidateNetworkTarget(host, port); err != nil {
				return nil, errImageKeyAddress
			}
			// A dedicated CONNECT proxy resolves and pins public addresses at
			// the egress boundary. A custom resolved-IP policy requires local
			// verification, so use a direct deployment for that combination.
			if proxy != nil && net.ParseIP(host) == nil && (p.IpFilterMode || len(p.IpList) > 0) {
				return nil, errImageKeyAddress
			}
			return proxy, nil
		},
		DialContext:         dial,
		TLSClientConfig:     &tls.Config{MinVersion: tls.VersionTLS12},
		TLSHandshakeTimeout: 10 * time.Second, IdleConnTimeout: 60 * time.Second,
		MaxIdleConns: 16, ForceAttemptHTTP2: true,
	}
	return &http.Client{Transport: transport, Timeout: 10 * time.Minute, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}, nil
}

func ForwardImageStudioKey(ctx context.Context, base, modelName, key string, body []byte, contentType string) (int, any, error) {
	target, err := imageKeyTarget(base, modelName)
	if err != nil {
		return http.StatusBadRequest, nil, err
	}
	client, err := imageKeyHTTPClient()
	if err != nil {
		return http.StatusBadGateway, nil, errImageKeyConnect
	}
	if strings.HasPrefix(contentType, "multipart/form-data;") && OpenDesignModel(modelName) != "" {
		target = strings.TrimSuffix(target, "/generations") + "/edits"
	}
	return requestKeyImage(ctx, client, target, modelName, key, body, contentType)
}

type studioImageData struct {
	URL string `json:"url,omitempty"`
	B64 string `json:"b64_json,omitempty"`
}
type studioInlineImage struct {
	MIME      string `json:"mimeType"`
	SnakeMIME string `json:"mime_type,omitempty"`
	Data      string `json:"data"`
}

// Return only the image fields consumed by the console. An upstream can
// echo submitted credentials, request headers, or prompts in error details,
// metadata and diagnostic messages; none belong in a dashboard response.
func requestKeyImage(ctx context.Context, client *http.Client, target, modelName, key string, body []byte, contentType string) (int, any, error) {
	gemini := IsGeminiStudioModel(modelName)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, target, bytes.NewReader(body))
	if err != nil {
		return http.StatusBadRequest, nil, errImageKeyAddress
	}
	req.Header.Set("Content-Type", contentType)
	req.Header.Set("Accept", "application/json")
	if gemini {
		req.Header.Set("x-goog-api-key", key)
	} else {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	var resp *http.Response
	if IsOpenDesignSeedream(req.URL, modelName) {
		resp, err = SendOpenDesignSeedream(client, req)
	} else {
		// A lost response may have already been billed. Do not allow replay.
		req.GetBody = nil
		resp, err = client.Do(req)
	}
	if err != nil {
		if errors.Is(err, errImageKeyAddress) {
			return http.StatusBadRequest, nil, errImageKeyAddress
		}
		return http.StatusBadGateway, nil, errImageKeyConnect
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return http.StatusBadGateway, nil, common.NewMessage("The selected image API returned HTTP {{status}}. Check the API key, model access, or upstream status.", map[string]any{"status": resp.StatusCode})
	}
	const maxReply = int64(64 << 20)
	if resp.ContentLength > maxReply {
		return http.StatusBadGateway, nil, errImageKeyResult
	}
	reader := &io.LimitedReader{R: resp.Body, N: maxReply + 1}
	if gemini {
		var result struct {
			Candidates []struct {
				Content struct {
					Parts []struct {
						Thought     bool               `json:"thought"`
						Inline      *studioInlineImage `json:"inlineData"`
						SnakeInline *studioInlineImage `json:"inline_data"`
					} `json:"parts"`
				} `json:"content"`
			} `json:"candidates"`
			PromptFeedback common.RawMessage `json:"promptFeedback"`
		}
		if err := common.DecodeJsonBody(reader, &result); err != nil || reader.N <= 0 || (result.Candidates == nil && result.PromptFeedback == nil) {
			return http.StatusBadGateway, nil, errImageKeyResult
		}
		parts := make([]map[string]*studioInlineImage, 0)
		for _, candidate := range result.Candidates {
			for _, part := range candidate.Content.Parts {
				im := part.Inline
				if im == nil {
					im = part.SnakeInline
				}
				if part.Thought || im == nil || im.Data == "" || strings.Contains(im.Data, key) {
					continue
				}
				if im.MIME == "" {
					im.MIME = im.SnakeMIME
				}
				im.SnakeMIME = ""
				switch im.MIME {
				case "image/png", "image/jpeg", "image/webp", "image/gif":
					parts = append(parts, map[string]*studioInlineImage{"inlineData": im})
				}
			}
		}
		return http.StatusOK, map[string]any{"candidates": []any{map[string]any{"content": map[string]any{"parts": parts}}}}, nil
	}
	var envelope struct {
		Data common.RawMessage `json:"data"`
	}
	if err := common.DecodeJsonBody(reader, &envelope); err != nil || reader.N <= 0 {
		return http.StatusBadGateway, nil, errImageKeyResult
	}
	var images []studioImageData
	switch common.GetJsonType(envelope.Data) {
	case "array":
		err = common.Unmarshal(envelope.Data, &images)
	case "object":
		var one studioImageData
		err = common.Unmarshal(envelope.Data, &one)
		images = []studioImageData{one}
	default:
		return http.StatusBadGateway, nil, errImageKeyResult
	}
	if err != nil {
		return http.StatusBadGateway, nil, errImageKeyResult
	}
	for i := range images {
		if strings.Contains(images[i].URL, key) || strings.Contains(images[i].B64, key) {
			return http.StatusBadGateway, nil, errImageKeyResult
		}
	}
	return http.StatusOK, map[string]any{"data": images}, nil
}
