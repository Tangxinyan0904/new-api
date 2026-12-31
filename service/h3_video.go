package service

import (
	"bytes"
	"context"
	"errors"
	"io"
	"maps"
	"mime"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
)

const H3VideoOrigin = "https://h3.coolhs.com"

var errH3Upload = errors.New("could not upload H3 video input")

// H3VideoBody runs after reservation. H3 references belong to one card, so
// never accept a client-supplied ref or forward credentials to a redirect.
func H3VideoBody(ctx context.Context, api *http.Client, authorization string, body map[string]any, files map[string][]*multipart.FileHeader) ([]byte, error) {
	parts := files["input_reference"]
	if api == nil || !strings.HasPrefix(authorization, "Bearer ") || len(authorization) <= len("Bearer ") ||
		len(files) != 1 || len(parts) == 0 || len(parts) > 15 {
		return nil, errH3Upload
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	client := *api
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	client.Jar = nil
	payload := maps.Clone(body)
	preset, _ := payload["preset"].(string)
	for _, file := range parts {
		media, _, _ := strings.Cut(file.Header.Get("Content-Type"), "/")
		key, endpoint, field := "images", "/api/v1/uploads", "files"
		switch media {
		case "image":
		case "video":
			key, endpoint, field = "ref_videos", "/api/v1/uploads/video", "file"
			if preset == "motion_transfer" || preset == "upscale" || preset == "upscale_fast" {
				key = "video"
			}
		case "audio":
			key, endpoint, field = "ref_audios", "/api/v1/uploads/audio", "file"
		default:
			return nil, errH3Upload
		}
		ref, err := uploadH3Reference(ctx, &client, authorization, endpoint, field, file)
		if err != nil {
			return nil, err
		}
		if key == "video" {
			payload[key] = ref
			continue
		}
		refs, _ := payload[key].([]string)
		payload[key] = append(refs, ref)
	}
	return common.Marshal(payload)
}

func uploadH3Reference(ctx context.Context, client *http.Client, authorization, endpoint, field string, file *multipart.FileHeader) (string, error) {
	src, err := file.Open()
	if err != nil {
		return "", errH3Upload
	}
	defer src.Close()
	// Stream each part from the reusable form, buffering only its envelope.
	var envelope bytes.Buffer
	writer := multipart.NewWriter(&envelope)
	disposition := mime.FormatMediaType("form-data", map[string]string{"name": field, "filename": file.Filename})
	if disposition == "" {
		return "", errH3Upload
	}
	header := make(textproto.MIMEHeader)
	header.Set("Content-Disposition", disposition)
	header.Set("Content-Type", file.Header.Get("Content-Type"))
	if _, err = writer.CreatePart(header); err != nil {
		return "", errH3Upload
	}
	split := envelope.Len()
	if err = writer.Close(); err != nil {
		return "", errH3Upload
	}
	data := io.MultiReader(bytes.NewReader(envelope.Bytes()[:split]), src, bytes.NewReader(envelope.Bytes()[split:]))
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, H3VideoOrigin+endpoint, data)
	if err != nil {
		return "", errH3Upload
	}
	req.ContentLength = int64(envelope.Len()) + file.Size
	req.Header.Set("Authorization", authorization)
	req.Header.Set("Content-Type", writer.FormDataContentType())
	resp, err := client.Do(req)
	if err != nil {
		return "", errH3Upload
	}
	defer resp.Body.Close()
	type asset struct {
		Ref string `json:"ref"`
	}
	var result struct {
		Items []asset `json:"items"`
		Item  asset   `json:"item"`
	}
	if resp.StatusCode/100 != 2 || common.DecodeJson(io.LimitReader(resp.Body, 64<<10), &result) != nil {
		return "", errH3Upload
	}
	if field == "files" {
		if len(result.Items) != 1 {
			return "", errH3Upload
		}
		result.Item = result.Items[0]
	}
	ref := result.Item.Ref
	if len(ref) == 0 || len(ref) > 256 || strings.ContainsAny(ref, "/\\?#\r\n\t ") {
		return "", errH3Upload
	}
	return ref, nil
}
