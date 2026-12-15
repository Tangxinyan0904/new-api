package service

import (
	"bytes"
	"fmt"
	"image"
	"image/png"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"strings"
	"testing"
	"testing/synctest"

	"github.com/QuantumNous/new-api/common"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type designTransport func(*http.Request) (*http.Response, error)

func (send designTransport) RoundTrip(r *http.Request) (*http.Response, error) { return send(r) }

func designResponse(status int, body string) *http.Response {
	return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body))}
}

func TestHappyWanSignedUploads(t *testing.T) {
	var pngData, form bytes.Buffer
	require.NoError(t, png.Encode(&pngData, image.NewRGBA(image.Rect(0, 0, 2, 2))))
	w := multipart.NewWriter(&form)
	// The input arrives out of order. An upload must retain its declared role.
	for _, field := range []string{"last_frame", "first_frame"} {
		part, err := w.CreatePart(textproto.MIMEHeader{
			"Content-Disposition": {fmt.Sprintf(`form-data; name="%s"; filename="image.png"`, field)},
			"Content-Type":        {"image/png"},
		})
		require.NoError(t, err)
		_, err = part.Write(pngData.Bytes())
		require.NoError(t, err)
	}
	require.NoError(t, w.Close())
	parsed, err := multipart.NewReader(&form, w.Boundary()).ReadForm(1024)
	require.NoError(t, err)
	defer parsed.RemoveAll()
	seconds, err := OpenDesignVideoInputSeconds(t.Context(), parsed.File)
	require.NoError(t, err)
	assert.Zero(t, seconds)
	for _, tc := range []struct {
		name, target     string
		commitCode, puts int
	}{
		{"ordered frames", "https://cdn.example/upload", 204, 2},
		{"no cleartext storage", "http://cdn.example/upload", 204, 0},
		{"stop on failed commit", "https://cdn.example/upload", 400, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var puts, uploads int
			api := &http.Client{Transport: designTransport(func(r *http.Request) (*http.Response, error) {
				assert.Equal(t, "POST", r.Method)
				assert.Equal(t, "amr-link.open-design.ai", r.URL.Host)
				assert.Equal(t, "Bearer mock-key", r.Header.Get("Authorization"))
				defer r.Body.Close()
				if r.URL.Path == "/api/v1/media/uploads" {
					uploads++
					return designResponse(201, fmt.Sprintf(`{"asset_id":"im%d","upload_url":"%s?sig=private"}`, uploads, tc.target)), nil
				}
				assert.Equal(t, fmt.Sprintf("/api/v1/media/uploads/im%d/commit", puts), r.URL.Path)
				return designResponse(tc.commitCode, `{"error":"private"}`), nil
			})}
			store := &http.Client{Transport: designTransport(func(r *http.Request) (*http.Response, error) {
				puts++
				assert.Equal(t, http.MethodPut, r.Method)
				assert.Empty(t, r.Header.Get("Authorization"))
				assert.Empty(t, r.Header.Get("Cookie"))
				assert.Equal(t, int64(pngData.Len()), r.ContentLength)
				body, err := io.ReadAll(r.Body)
				require.NoError(t, err)
				assert.Equal(t, pngData.Bytes(), body)
				return designResponse(200, ""), nil
			})}
			c := designMediaClient{api: api, uploads: store, authorization: "Bearer mock-key"}
			got, err := c.videoBody(t.Context(), map[string]any{"model": "happywan", "watermark": false}, parsed.File)
			assert.Equal(t, tc.puts, puts)
			if tc.puts != 2 {
				require.ErrorIs(t, err, errDesignVideoUpload)
				assert.NotContains(t, err.Error(), "private")
				assert.Nil(t, got)
				assert.Equal(t, 1, uploads)
				return
			}
			require.NoError(t, err)
			assert.JSONEq(t, `{"model":"happywan","watermark":false,"images":[{"role":"first_frame","asset_id":"im1"},{"role":"last_frame","asset_id":"im2"}]}`, string(got))
		})
	}
}

func TestOpenDesignMediaEdits(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var original, formBody bytes.Buffer
		require.NoError(t, png.Encode(&original, image.NewRGBA(image.Rect(0, 0, 1, 1))))
		w := multipart.NewWriter(&formBody)
		for k, v := range map[string]string{"model": OpenDesignSeedream, "prompt": "blue sky", "aspect_ratio": "9:16", "size": "1.5K", "watermark": "false", "seed": "0", "optimize_prompt": "false"} {
			require.NoError(t, w.WriteField(k, v))
		}
		for range 2 {
			part, err := w.CreateFormFile("image[]", "picture.png")
			require.NoError(t, err)
			_, err = part.Write(original.Bytes())
			require.NoError(t, err)
		}
		require.NoError(t, w.Close())
		req, err := http.NewRequest("POST", OpenDesignMediaOrigin+"/v1/images/edits", &formBody)
		require.NoError(t, err)
		req.Header.Set("Content-Type", w.FormDataContentType())
		const credential = "Bearer studio-fixture"
		req.Header.Set("Authorization", credential)
		uploads, puts, commits, submits, polls := 0, 0, 0, 0, 0
		api := &http.Client{Transport: designTransport(func(r *http.Request) (*http.Response, error) {
			assert.Equal(t, credential, r.Header.Get("Authorization"))
			assert.Equal(t, "amr-link.open-design.ai", r.URL.Host)
			var b []byte
			if r.Body != nil {
				defer r.Body.Close()
				b, _ = io.ReadAll(r.Body)
			}
			switch r.Method + " " + r.URL.Path {
			case "POST /api/v1/media/uploads":
				uploads++
				assert.JSONEq(t, fmt.Sprintf(`{"mime_type":"image/png","size_bytes":%d}`, original.Len()), string(b))
				return designResponse(201, fmt.Sprintf(`{"asset_id":"a%d","upload_url":"https://assets.example.test/input%d?sig=fixture"}`, uploads, uploads)), nil
			case "POST /api/v1/media/uploads/a1/commit", "POST /api/v1/media/uploads/a2/commit":
				commits++
				assert.Equal(t, commits, puts)
				return designResponse(204, ""), nil
			case "POST /api/v1/media/images/edits":
				submits++
				assert.Equal(t, 2, commits)
				assert.NotEmpty(t, r.Header.Get("Idempotency-Key"))
				assert.JSONEq(t, `{"model":"seedream-5.5","prompt":"blue sky","output":{"resolution":"1.5K","aspect_ratio":"9:16"},"seed":0,"optimize_prompt":false,"watermark":false,"images":["a1","a2"]}`, string(b))
				return designResponse(202, `{"task_id":"job_1"}`), nil
			case "GET /api/v1/media/images/tasks/job_1":
				polls++
				if polls == 1 {
					return designResponse(503, ""), nil
				}
				if polls == 2 {
					return designResponse(200, `{"status":"running"}`), nil
				}
				return designResponse(200, `{"status":"succeeded","assets":[{"url":"https://assets.example.test/done.png"}]}`), nil
			}
			t.Fatalf("unexpected API path %s", r.URL.Path)
			return nil, nil
		})}
		cdn := &http.Client{Transport: designTransport(func(r *http.Request) (*http.Response, error) {
			puts++
			assert.Equal(t, "PUT", r.Method)
			assert.Equal(t, "assets.example.test", r.URL.Host)
			assert.Equal(t, fmt.Sprintf("/input%d", puts), r.URL.Path)
			assert.Empty(t, r.Header.Get("Authorization"))
			assert.Empty(t, r.Header.Get("Cookie"))
			assert.Equal(t, "image/png", r.Header.Get("Content-Type"))
			body, err := io.ReadAll(r.Body)
			require.NoError(t, err)
			assert.Equal(t, original.Bytes(), body)
			return designResponse(200, ""), nil
		})}
		result, err := (designMediaClient{api: api, uploads: cdn, authorization: credential}).generate(req)
		require.NoError(t, err)
		defer result.Body.Close()
		body, err := io.ReadAll(result.Body)
		require.NoError(t, err)
		assert.JSONEq(t, `{"data":[{"url":"https://assets.example.test/done.png"}]}`, string(body))
		assert.Equal(t, 1, submits)
		assert.Equal(t, 3, polls)
	})
}

func TestOpenDesignGenerationContracts(t *testing.T) {
	for _, tc := range []struct {
		name, body, result  string
		compatible, success bool
	}{
		{"square generation", `{"model":"seedream-5.5","prompt":"sky","size":"1K"}`, "", true, true},
		{"wide generation", `{"model":"seedream-5.5","prompt":"sky","size":"2K","aspect_ratio":"16:9"}`, `{"status":"succeeded","assets":[{"url":"https://cdn.example.test/img.png"}]}`, false, true},
		{"failed", `{"model":"seedream-5.5","prompt":"sky","size":"1.5K"}`, `{"status":"failed","error":"secret failure"}`, false, false},
		{"cancelled", `{"model":"seedream-5.5","prompt":"sky","size":"1.5K"}`, `{"status":"cancelled"}`, false, false},
		{"missing image", `{"model":"seedream-5.5","prompt":"sky","size":"1.5K"}`, `{"status":"succeeded","assets":[]}`, false, false},
		{"invalid URL", `{"model":"seedream-5.5","prompt":"sky","size":"1.5K"}`, `{"status":"succeeded","assets":[{"url":"http://localhost/f.png"}]}`, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req, err := http.NewRequest("POST", OpenDesignMediaOrigin+"/v1/images/generations", strings.NewReader(tc.body))
			require.NoError(t, err)
			assert.True(t, IsOpenDesignSeedream(req.URL, OpenDesignSeedream))
			assert.False(t, IsOpenDesignSeedream(req.URL, OpenDesignBanana))
			other, err := url.Parse("https://amr-link.open-design.ai.invalid/v1/images/generations")
			require.NoError(t, err)
			assert.False(t, IsOpenDesignSeedream(other, OpenDesignSeedream))
			var calls []string
			client := &http.Client{Transport: designTransport(func(r *http.Request) (*http.Response, error) {
				calls = append(calls, r.URL.Path)
				if r.Method == http.MethodGet {
					return designResponse(200, tc.result), nil
				}
				defer r.Body.Close()
				b, err := io.ReadAll(r.Body)
				require.NoError(t, err)
				if tc.compatible {
					assert.JSONEq(t, tc.body, string(b))
					return designResponse(200, `{"data":[{"b64_json":"b2s="}]}`), nil
				}
				var payload map[string]any
				require.NoError(t, common.Unmarshal(b, &payload))
				assert.NotContains(t, payload, "size")
				assert.NotContains(t, payload, "n")
				assert.Contains(t, payload, "output")
				return designResponse(202, `{"task_id":"job"}`), nil
			})}
			resp, err := SendOpenDesignSeedream(client, req)
			if tc.success {
				require.NoError(t, err)
				resp.Body.Close()
			} else {
				require.ErrorIs(t, err, errDesignMedia)
				assert.Nil(t, resp)
				assert.NotContains(t, err.Error(), "secret")
			}
			if tc.compatible {
				assert.Equal(t, []string{"/v1/images/generations"}, calls)
			} else {
				assert.Equal(t, []string{"/api/v1/media/images/generations", "/api/v1/media/images/tasks/job"}, calls)
			}
		})
	}
}
