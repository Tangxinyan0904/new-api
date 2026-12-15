package service

import (
	"bytes"
	"context"
	"errors"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/gin-gonic/gin/binding"
)

// Only the official Cloud API has the Media routes. A compatible gateway may
// expose these model names but must receive an ordinary Images request.
const OpenDesignMediaOrigin = "https://amr-link.open-design.ai"

var errDesignMedia = errors.New("OpenDesign image task did not return a usable result")
var errDesignPollUnavailable = errors.New("OpenDesign image task status temporarily unavailable")

func IsOpenDesignSeedream(u *url.URL, model string) bool {
	return OpenDesignModel(model) == OpenDesignSeedream && u.Scheme == "https" && u.Host == "amr-link.open-design.ai" && u.User == nil &&
		(u.Path == "/v1/images/generations" || u.Path == "/v1/images/edits")
}

type designMediaClient struct {
	api           *http.Client
	uploads       *http.Client
	authorization string
}

// Advanced Seedream profiles need the asynchronous Media API. Keep the
// original billing session alive until it produces a usable Images response.
func SendOpenDesignSeedream(client *http.Client, req *http.Request) (*http.Response, error) {
	uploadClient, err := studioFileClient()
	if err != nil {
		return nil, errDesignMedia
	}
	transport := designMediaClient{api: client, uploads: uploadClient, authorization: req.Header.Get("Authorization")}
	return transport.generate(req)
}

func (c designMediaClient) generate(req *http.Request) (*http.Response, error) {
	if req.Body == nil {
		return nil, errDesignMedia
	}
	defer req.Body.Close()
	if req.ContentLength > StudioEditBytes {
		return nil, errDesignMedia
	}
	// Reuse the relay's body reader for a compatible request. A second
	// in-memory copy of a whole multi-image payload is unnecessary.
	reopen := req.GetBody
	req.GetBody = nil
	limited := &io.LimitedReader{R: req.Body, N: StudioEditBytes + 1}
	var reader io.Reader = limited
	var buffered bytes.Buffer
	if reopen == nil {
		reader = io.TeeReader(reader, &buffered)
	}
	var p OpenDesignImage
	var images []*multipart.FileHeader
	if req.URL.Path == "/v1/images/edits" && strings.HasPrefix(req.Header.Get("Content-Type"), "multipart/form-data") {
		edit := req.Clone(req.Context())
		edit.Body = io.NopCloser(reader)
		parts, err := edit.MultipartReader()
		if err != nil {
			return nil, errDesignMedia
		}
		form, err := parts.ReadForm(4 << 20)
		if err != nil {
			return nil, errDesignMedia
		}
		defer form.RemoveAll()
		images = form.File["image[]"]
		if len(images) == 0 {
			images = form.File["image"]
		}
		if len(images) == 0 || len(form.File) != 1 || binding.MapFormWithTag(&p, form.Value, "json") != nil {
			return nil, errDesignMedia
		}
	} else if common.DecodeJsonBody(reader, &p) != nil {
		return nil, errDesignMedia
	}
	if limited.N <= 0 {
		return nil, errDesignMedia
	}

	advanced := len(images) > 1 || p.Seed != nil || p.OptimizePrompt != nil || p.Watermark != nil || p.OutputFormat != nil || p.Background != nil ||
		(p.Size != nil && *p.Size == "1.5K") || (p.AspectRatio != nil && *p.AspectRatio != "1:1")
	if !advanced {
		if reopen != nil {
			body, err := reopen()
			if err != nil {
				return nil, errDesignMedia
			}
			req.Body = body
		} else {
			if _, err := io.Copy(io.Discard, reader); err != nil || limited.N <= 0 {
				return nil, errDesignMedia
			}
			req.Body = io.NopCloser(&buffered)
		}
		return c.api.Do(req)
	}
	if OpenDesignModel(p.Model) != OpenDesignSeedream || p.Validate(len(images)) != nil || (len(images) == 0 && req.URL.Path == "/v1/images/edits") {
		return nil, errDesignMedia
	}
	ctx, cancel := context.WithTimeout(req.Context(), 9*time.Minute)
	defer cancel()
	aspect := "1:1"
	if p.AspectRatio != nil {
		aspect = *p.AspectRatio
	}
	// The Media API accepts output or size, never both. It only accepts
	// committed assets belonging to the same workspace, never client URLs.
	input := struct {
		Model          string            `json:"model"`
		Prompt         string            `json:"prompt"`
		Output         map[string]string `json:"output"`
		Images         []string          `json:"images,omitempty"`
		OutputFormat   *string           `json:"output_format,omitempty"`
		Background     *string           `json:"background,omitempty"`
		Seed           *int64            `json:"seed,omitempty"`
		OptimizePrompt *bool             `json:"optimize_prompt,omitempty"`
		Watermark      *bool             `json:"watermark,omitempty"`
	}{Model: OpenDesignSeedream, Prompt: p.Prompt, Output: map[string]string{"resolution": *p.Size, "aspect_ratio": aspect},
		OutputFormat: p.OutputFormat, Background: p.Background, Seed: p.Seed, OptimizePrompt: p.OptimizePrompt, Watermark: p.Watermark}
	path := "/images/generations"
	for _, file := range images {
		id, err := c.upload(ctx, file)
		if err != nil {
			return nil, err
		}
		input.Images = append(input.Images, id)
		path = "/images/edits"
	}
	var task struct {
		ID string `json:"task_id"`
	}
	if err := c.call(ctx, path, input, &task); err != nil || !validDesignID(task.ID) {
		return nil, errDesignMedia
	}
	pollErrors := 0
	for {
		var result struct {
			Status string            `json:"status"`
			Assets []studioImageData `json:"assets"`
		}
		err := c.call(ctx, "/images/tasks/"+task.ID, nil, &result)
		if errors.Is(err, errDesignPollUnavailable) && pollErrors < 3 {
			pollErrors++
			result.Status = "pending"
		} else if err != nil {
			return nil, err
		} else {
			pollErrors = 0
		}
		switch result.Status {
		case "succeeded":
			var outputs []studioImageData
			for _, asset := range result.Assets {
				link, err := url.Parse(asset.URL)
				if err != nil || !studioImageDownloadURL(link) {
					continue
				}
				outputs = append(outputs, studioImageData{URL: asset.URL})
			}
			if len(outputs) == 0 {
				return nil, errDesignMedia
			}
			data, err := common.Marshal(map[string]any{"data": outputs})
			if err != nil {
				return nil, errDesignMedia
			}
			return &http.Response{StatusCode: http.StatusOK, Status: "200 OK", Header: http.Header{"Content-Type": {"application/json"}},
				ContentLength: int64(len(data)), Body: io.NopCloser(bytes.NewReader(data)), Request: req}, nil
		case "pending", "queued", "running", "processing", "submitted", "created", "in_progress":
			select {
			case <-ctx.Done():
				return nil, errDesignMedia
			case <-time.After(2 * time.Second):
			}
		default:
			return nil, errDesignMedia
		}
	}
}

func validDesignID(id string) bool {
	return id != "" && id != "." && id != ".." && len(id) <= 256 && url.PathEscape(id) == id
}

// Never include the API key in signed uploads or expose upstream bodies,
// asset URLs, or request parameters in application errors.
func (c designMediaClient) call(ctx context.Context, path string, input, output any) error {
	method := http.MethodGet
	var body io.Reader
	if input != nil {
		method = http.MethodPost
		raw, err := common.Marshal(input)
		if err != nil {
			return errDesignMedia
		}
		body = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, OpenDesignMediaOrigin+"/api/v1/media"+path, body)
	if err != nil {
		return errDesignMedia
	}
	req.Header.Set("Authorization", c.authorization)
	if input != nil {
		req.Header.Set("Content-Type", "application/json")
		if strings.HasPrefix(path, "/images/") {
			req.Header.Set("Idempotency-Key", common.GetUUID())
		}
	}
	resp, err := c.api.Do(req)
	if err != nil {
		if method == http.MethodGet && ctx.Err() == nil {
			return errDesignPollUnavailable
		}
		return errDesignMedia
	}
	defer resp.Body.Close()
	if method == http.MethodGet && (resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode >= 500) {
		return errDesignPollUnavailable
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return errDesignMedia
	}
	if output == nil {
		return nil
	}
	r := &io.LimitedReader{R: resp.Body, N: (1 << 20) + 1}
	if common.DecodeJsonBody(r, output) != nil || r.N <= 0 {
		return errDesignMedia
	}
	return nil
}

func (c designMediaClient) upload(ctx context.Context, file *multipart.FileHeader) (string, error) {
	src, format, err := openStudioReference(file)
	if err != nil {
		return "", errDesignMedia
	}
	defer src.Close()
	return c.uploadAsset(ctx, src, "image/"+format, file.Size)
}

// The signed storage PUT carries neither the channel key nor client headers.
func (c designMediaClient) uploadAsset(ctx context.Context, src io.Reader, mimeType string, size int64) (string, error) {
	var target struct {
		ID  string `json:"asset_id"`
		URL string `json:"upload_url"`
	}
	if err := c.call(ctx, "/uploads", map[string]any{"mime_type": mimeType, "size_bytes": size}, &target); err != nil || !validDesignID(target.ID) {
		return "", errDesignMedia
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, target.URL, src)
	if err != nil || !studioImageDownloadURL(req.URL) {
		return "", errDesignMedia
	}
	req.Header.Set("Content-Type", mimeType)
	req.ContentLength = size
	resp, err := c.uploads.Do(req)
	if err != nil {
		return "", errDesignMedia
	}
	resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", errDesignMedia
	}
	if err = c.call(ctx, "/uploads/"+target.ID+"/commit", struct{}{}, nil); err != nil {
		return "", err
	}
	return target.ID, nil
}
