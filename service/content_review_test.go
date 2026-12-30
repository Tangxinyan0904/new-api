package service

import (
	"bytes"
	"context"
	"encoding/base64"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func setupReview(t *testing.T) *reviewService {
	t.Helper()
	t.Setenv("CONTENT_REVIEW_DIR", t.TempDir())
	old, oldDB, oldLog, oldClient := reviews, model.DB, model.LOG_DB, ssrfProtectedHTTPClient
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	pool, err := db.DB()
	require.NoError(t, err)
	pool.SetMaxOpenConns(1)
	require.NoError(t, db.AutoMigrate(&model.User{}, &model.ContentReview{}, &model.ContentReviewBlock{}, &model.ContentReviewSetting{}, &model.Log{}, &model.SystemTask{}))
	require.NoError(t, db.Create(&model.User{Id: 91, Username: "selected", AffCode: "selected"}).Error)
	model.DB, model.LOG_DB = db, db
	reviews = newReviewService()
	t.Cleanup(func() {
		reviews, model.DB, model.LOG_DB, ssrfProtectedHTTPClient = old, oldDB, oldLog, oldClient
		assert.NoError(t, pool.Close())
	})
	return reviews
}

func captureForReview(t *testing.T, id string, user int, typ string, body []byte, marker string) {
	t.Helper()
	r := gin.New()
	r.POST("/v1/chat/completions", func(c *gin.Context) {
		c.Set("id", user)
		c.Set(common.RequestIdKey, id)
		defer common.CleanupBodyStorage(c)
		c.Next()
	}, CaptureContentReview, func(c *gin.Context) {
		// Ingress plugins may change the request before the first attempt.
		storage, err := common.GetBodyStorage(c)
		require.NoError(t, err)
		actual, err := storage.Bytes()
		require.NoError(t, err)
		require.Equal(t, body, actual)
		if typ == "application/json" {
			var request struct {
				Model string `json:"model"`
			}
			require.NoError(t, common.Unmarshal(actual, &request))
			c.Set(ReviewModelKey, request.Model)
			c.Set("original_model", "upstream-remap")
		}
		common.CleanupBodyStorage(c)
		c.Set(common.KeyRequestBody, []byte(`{"prompt":"rewritten"}`))
		c.Status(http.StatusCreated)
		c.Header("Content-Type", "application/json")
		_, err = c.Writer.WriteString(`{"choices":[{"message":{"content":"client-visible answer","reasoning_content":"public explanation"}}]}`)
		require.NoError(t, err)
	})
	req := httptest.NewRequest("POST", "/v1/chat/completions?key=not-retained", bytes.NewReader(body))
	req.Header.Set("Content-Type", typ)
	req.Header.Set("Authorization", "Bearer gateway-credential")
	if marker != "" {
		req.Header.Set(reviewOriginHeader, marker)
	}
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	require.Equal(t, http.StatusCreated, w.Code)
}

func TestReviewScopeBodyAndExpiry(t *testing.T) {
	s := setupReview(t)
	cfg := model.ContentReviewSetting{Enabled: true, Scope: "user", RetentionDays: 2}
	body := []byte(` {"messages":[{"role":"user","content":"keep this input"}],"extra":{"api_key":"never retained"},"n":9007199254740993} `)
	captureForReview(t, "disabled", 91, "application/json", body, "")
	require.Error(t, SaveContentReviewSetting(cfg, ReviewCredentials{}))
	cfg.UserID = 91
	require.NoError(t, SaveContentReviewSetting(cfg, ReviewCredentials{}))
	captureForReview(t, "excluded", 92, "application/json", body, "")
	captureForReview(t, "selected", 91, "application/json", body, "fake-marker")
	var n int64
	require.NoError(t, model.DB.Model(&model.ContentReview{}).Count(&n).Error)
	require.EqualValues(t, 1, n)
	r, raw, _, err := ReadContentReview("selected")
	require.NoError(t, err)
	assert.Equal(t, model.ReviewStored, r.Status)
	assert.Equal(t, strings.Replace(string(body), "never retained", "[redacted]", 1), string(raw))
	file := s.policy.Load().archive.path(r)
	disk, err := os.ReadFile(file)
	require.NoError(t, err)
	assert.NotContains(t, string(disk), "keep this input")
	assert.NotContains(t, string(disk), "client-visible answer")
	assert.NotContains(t, string(disk), "public explanation")
	other, err := openReviewArchive(reviewDirectory(), s.policy.Load().ArchiveID)
	require.NoError(t, err)
	again, err := other.read(r)
	require.NoError(t, err)
	assert.Equal(t, raw, again)
	dir := reviewDirectory()
	otherDir := t.TempDir()
	t.Setenv("CONTENT_REVIEW_DIR", otherDir)
	require.Error(t, s.reload())
	assert.True(t, ContentReviewSettings().StorageUnavailable)
	files, err := os.ReadDir(otherDir)
	require.NoError(t, err)
	assert.Empty(t, files)
	_, _, _, err = ReadContentReview("selected")
	require.Error(t, err)
	t.Setenv("CONTENT_REVIEW_DIR", dir)
	require.NoError(t, s.reload())
	assert.False(t, ContentReviewSettings().StorageUnavailable)
	// Corrupt the request section. The last byte is now in the
	// independently authenticated response (covered in the stream test).
	disk[reviewHeaderSize] ^= 1
	require.NoError(t, os.WriteFile(file, disk, 0600))
	_, err = other.read(r)
	require.Error(t, err)
	count, err := s.policy.Load().archive.purge(t.Context(), reviewRetentionCutoff{expiredBefore: r.CreatedAt})
	require.NoError(t, err)
	assert.Equal(t, 1, count)
	assert.NoFileExists(t, file)
	_, _, _, err = ReadContentReview("selected")
	require.Error(t, err)
}

func TestReviewKeepsToolsAndHistoricalReasoningOutOfAIInput(t *testing.T) {
	content, err := ParseReviewContent("application/json", []byte(`{"input":[
   {"type":"message","role":"developer","content":"policy"},
   {"type":"message","role":"user","content":[{"type":"input_text","text":"hello"}]},
   {"type":"custom_tool_call","input":"private tool arguments"},
   {"type":"custom_tool_call_output","output":"private tool result"},
   {"type":"reasoning","encrypted_content":"ciphertext","summary":[]},
   {"type":"message","role":"assistant","content":[{"type":"output_text","text":"old answer"}]}
 ]}`))
	require.NoError(t, err)
	require.Len(t, content.Parts, 1)
	assert.Equal(t, "hello", content.Parts[0].Text)

	content, err = ParseReviewContent("application/json", []byte(`{"type":"response.create","response":{"input":[{"role":"user","content":"question"},{"role":"assistant","content":"past answer"}]}}`))
	require.NoError(t, err)
	require.Len(t, content.Parts, 1)
	assert.Equal(t, "question", content.Parts[0].Text)
}

func TestReviewMultipartAndUserMessages(t *testing.T) {
	setupReview(t)
	require.NoError(t, SaveContentReviewSetting(model.ContentReviewSetting{Enabled: true, Scope: "all", RetentionDays: 1}, ReviewCredentials{}))
	png := []byte("\x89PNG\r\n\x1a\nimage-bytes")
	encoded := base64.StdEncoding.EncodeToString(png)
	examples := []string{
		`{"messages":[{"role":"system","content":"secret"},{"role":"assistant","content":"previous"},{"role":"user","content":[{"type":"text","text":"draw"},{"type":"image_url","image_url":{"url":"data:image/png;base64,` + encoded + `"}}]}]}`,
		`{"input":[{"role":"user","content":[{"type":"input_text","text":"draw"},{"type":"input_image","image_url":"data:image/png;base64,` + encoded + `"}]},{"type":"function_call_output","output":"hidden"}]}`,
		`{"messages":[{"role":"user","content":[{"type":"text","text":"draw"},{"type":"image","source":{"type":"base64","media_type":"image/png","data":"` + encoded + `"}}]}]}`,
		`{"contents":[{"role":"model","parts":[{"text":"secret"}]},{"role":"user","parts":[{"text":"draw"},{"inlineData":{"mimeType":"image/png","data":"` + encoded + `"}}]}]}`,
	}
	for _, input := range examples {
		c, err := ParseReviewContent("application/json", []byte(input))
		require.NoError(t, err)
		require.Len(t, c.Parts, 2)
		assert.Equal(t, "draw", c.Parts[0].Text)
		assert.Equal(t, "image", c.Parts[1].Kind)
		assert.Equal(t, png, c.Parts[1].Data)
	}
	var buf bytes.Buffer
	form := multipart.NewWriter(&buf)
	require.NoError(t, form.WriteField("prompt", "edit"))
	require.NoError(t, form.WriteField("model", "image-a"))
	for _, part := range []struct {
		name string
		body []byte
	}{{"user.png", png}, {"other.dat", []byte{0, 0, 1, 255}}} {
		dst, err := form.CreateFormFile("image", part.name)
		require.NoError(t, err)
		_, err = dst.Write(part.body)
		require.NoError(t, err)
	}
	require.NoError(t, form.Close())
	captureForReview(t, "image-request", 97, form.FormDataContentType(), buf.Bytes(), "")
	record, body, _, err := ReadContentReview("image-request")
	require.NoError(t, err)
	require.Equal(t, buf.Bytes(), body)
	c, err := ParseReviewContent(record.MediaType, body)
	require.NoError(t, err)
	require.Len(t, c.Parts, 3)
	assert.Equal(t, png, c.Parts[0].Data)
	assert.Equal(t, []byte{0, 0, 1, 255}, c.Parts[1].Data)
	assert.Equal(t, "edit", c.Parts[2].Text)
}

func TestReviewAIUsesUserContentAfterRelay(t *testing.T) {
	s := setupReview(t)
	var forwarded []byte
	var marker string
	var seenKey string
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenKey = r.Header.Get("Authorization")
		switch r.URL.Path {
		case "/v1/models":
			_, _ = io.WriteString(w, `{"data":[{"id":"vision-z"},{"id":"vision-a"},{"id":"vision-a"}]}`)
		case "/v1/chat/completions":
			marker = r.Header.Get(reviewOriginHeader)
			forwarded, _ = io.ReadAll(r.Body)
			_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"{\"flagged\":true,\"reason\":\"test violation\"}"}}]}`)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(server.Close)
	ssrfProtectedHTTPClient = server.Client()
	creds := ReviewCredentials{APIKey: "provider-test"}
	cfg := model.ContentReviewSetting{Enabled: true, Scope: "all", RetentionDays: 1, AIEnabled: true, BaseURL: server.URL + "/v1/chat/completions", Model: "vision-z", Instructions: "test policy"}
	require.NoError(t, SaveContentReviewSetting(cfg, creds))
	p := s.policy.Load()
	require.NotContains(t, p.KeyCiphertext, "provider-test")
	dto, err := common.Marshal(p.ContentReviewSetting)
	require.NoError(t, err)
	assert.NotContains(t, string(dto), p.KeyCiphertext)
	ids, err := ListContentReviewModels(t.Context(), server.URL, ReviewCredentials{})
	require.NoError(t, err)
	assert.Equal(t, []string{"vision-a", "vision-z"}, ids)
	assert.Equal(t, "Bearer provider-test", seenKey)
	body := []byte(`{"model":"customer-model","messages":[{"role":"system","content":"private-system"},{"role":"assistant","content":"private-output"},{"role":"user","content":[{"type":"text","text":"user input"},{"type":"image_url","image_url":{"url":"data:image/png;base64,iVBORw0KGgo="}}]}]}`)
	captureForReview(t, "chat", 91, "application/json", body, "")
	assert.Empty(t, forwarded)
	now := time.Now()
	job, err := model.ClaimContentReview(now.Unix(), cfg.Cutoff(now), p.Revision)
	require.NoError(t, err)
	require.NotNil(t, job)
	duplicate, err := model.ClaimContentReview(now.Unix(), cfg.Cutoff(now), p.Revision)
	require.NoError(t, err)
	assert.Nil(t, duplicate)
	require.NoError(t, s.runReview(t.Context(), p, job))
	assert.Contains(t, string(forwarded), "user input")
	assert.Contains(t, string(forwarded), "vision-z")
	assert.Contains(t, string(forwarded), "test policy")
	assert.Contains(t, string(forwarded), "data:image/png;base64,")
	for _, private := range []string{"gateway-credential", "private-system", "private-output", "customer-model", "not-retained", "client-visible answer", "public explanation"} {
		assert.NotContains(t, string(forwarded), private)
	}
	require.NotEmpty(t, marker)
	captureForReview(t, "review-of-review", 91, "application/json", forwarded, marker)
	_, _, _, err = ReadContentReview("review-of-review")
	require.Error(t, err)
	record, raw, reason, err := ReadContentReview("chat")
	require.NoError(t, err)
	assert.Equal(t, body, raw)
	assert.Equal(t, "test violation", reason)
	assert.Equal(t, model.ReviewFlagged, record.Status)
	assert.NotContains(t, record.Result, "test violation")
	var user model.User
	require.NoError(t, model.DB.First(&user, 91).Error)
	assert.NotEqual(t, common.UserStatusDisabled, user.Status)
	captureForReview(t, "old-scope", 91, "application/json", body, "")
	cfg.BaseURL = "https://example.invalid/v1"
	require.NoError(t, SaveContentReviewSetting(cfg, ReviewCredentials{}))
	assert.Empty(t, s.policy.Load().KeyCiphertext)
	job, err = model.ClaimContentReview(time.Now().Unix(), cfg.Cutoff(time.Now()), s.policy.Load().Revision)
	require.NoError(t, err)
	require.Nil(t, job)
	record, _, _, err = ReadContentReview("old-scope")
	require.NoError(t, err)
	assert.Equal(t, model.ReviewSkipped, record.Status)
}

func TestReviewWorkerFailureAndSnapshotIsolation(t *testing.T) {
	s := setupReview(t)
	var requests atomic.Int32
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			http.Redirect(w, r, "/different-service", http.StatusTemporaryRedirect)
		case "/v1/chat/completions":
			if requests.Add(1) == 1 {
				w.WriteHeader(http.StatusTooManyRequests)
				return
			}
			_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"{\"flagged\":true,\"reason\":\"\"}"}}]}`)
		default:
			t.Error("the review client followed a redirect")
		}
	}))
	t.Cleanup(server.Close)
	ssrfProtectedHTTPClient = server.Client()
	cfg := model.ContentReviewSetting{Enabled: true, AIEnabled: true, BaseURL: server.URL, Model: "vision", Scope: "all", RetentionDays: 1}
	for _, raw := range []string{"http://remote.example", "https://user:pass@review.example", "https://review.example?token=hidden", "https://review.example/v1#fragment"} {
		invalid := cfg
		invalid.BaseURL = raw
		require.Error(t, SaveContentReviewSetting(invalid, ReviewCredentials{}))
	}
	require.NoError(t, SaveContentReviewSetting(cfg, ReviewCredentials{APIKey: "fixture-key"}))
	_, err := ListContentReviewModels(t.Context(), cfg.BaseURL, ReviewCredentials{})
	require.Error(t, err)
	captureForReview(t, "retry", 91, "application/json", []byte(`{"input":"test"}`), "")
	p := s.policy.Load()
	cfg.RetentionDays = 3
	require.NoError(t, SaveContentReviewSetting(cfg, ReviewCredentials{}))
	assert.Equal(t, p.Revision, s.policy.Load().Revision)
	assert.Equal(t, p.KeyCiphertext, s.policy.Load().KeyCiphertext)
	now := time.Now().Unix()
	for attempt, expected := range []string{model.ReviewQueued, model.ReviewQueued, model.ReviewFailed} {
		job, err := model.ClaimContentReview(now, 1, p.Revision)
		require.NoError(t, err)
		require.NotNil(t, job)
		require.NoError(t, s.runReview(t.Context(), p, job))
		r, _, reason, err := ReadContentReview("retry")
		require.NoError(t, err)
		assert.Equal(t, expected, r.Status)
		assert.Empty(t, reason)
		assert.Equal(t, attempt+1, r.Attempts)
		now = r.DueAt
	}
	assert.EqualValues(t, 3, requests.Load())
	// A text-only verdict must not clear an inaccessible reference image.
	captureForReview(t, "reference", 91, "application/json", []byte(`{"input":[{"role":"user","content":[{"type":"input_text","text":"check this"},{"type":"input_image","file_id":"remote-image"}]}]}`), "")
	ref, err := model.ClaimContentReview(time.Now().Unix(), 1, p.Revision)
	require.NoError(t, err)
	require.NotNil(t, ref)
	require.NoError(t, s.runReview(t.Context(), p, ref))
	stored, _, _, err := ReadContentReview("reference")
	require.NoError(t, err)
	assert.Equal(t, model.ReviewFailed, stored.Status)
	assert.EqualValues(t, 3, requests.Load())
	captureForReview(t, "pending", 91, "application/json", []byte(`{"input":"old scope"}`), "")
	job, err := model.ClaimContentReview(time.Now().Unix(), 1, p.Revision)
	require.NoError(t, err)
	require.NotNil(t, job)
	cfg.Enabled = false
	require.NoError(t, SaveContentReviewSetting(cfg, ReviewCredentials{ClearKey: true}))
	assert.False(t, ContentReviewSettings().HasKey)
	require.NoError(t, s.runReview(t.Context(), p, job))
	r, _, _, err := ReadContentReview("pending")
	require.NoError(t, err)
	assert.Equal(t, model.ReviewSkipped, r.Status)
	assert.EqualValues(t, 3, requests.Load())
}

func TestReviewGracefulShutdownAndExpiry(t *testing.T) {
	setupReview(t)
	oldMaster := common.IsMasterNode
	common.IsMasterNode = false
	t.Cleanup(func() { common.IsMasterNode = oldMaster })
	cfg := model.ContentReviewSetting{Enabled: true, Scope: "all", RetentionDays: 1}
	require.NoError(t, SaveContentReviewSetting(cfg, ReviewCredentials{}))
	stop := StartContentReview()
	raw := []byte(`{"prompt":"retained","meta":{"apiKey":"sensitive","accessToken":"hidden"}}`)
	captureForReview(t, "after-shutdown", 91, "application/json", raw, "")
	require.NoError(t, stop(t.Context()))
	r, body, _, err := ReadContentReview("after-shutdown")
	require.NoError(t, err)
	assert.JSONEq(t, `{"prompt":"retained","meta":{"apiKey":"[redacted]","accessToken":"[redacted]"}}`, string(body))
	expiredAt := cfg.Cutoff(time.Now())
	archive := reviews.policy.Load().archive
	old := &model.ContentReview{RequestID: "expires", CreatedAt: expiredAt, Status: model.ReviewStored, UserID: 91}
	require.NoError(t, archive.save(old, body, nil))
	_, _, _, err = ReadContentReview("expires")
	require.Error(t, err)
	assert.FileExists(t, archive.path(old))
	_, _, err = ReadContentReviewResponse("expires")
	require.Error(t, err)
	count, err := archive.purge(t.Context(), reviewRetentionCutoff{expiredBefore: expiredAt})
	require.NoError(t, err)
	assert.Equal(t, 1, count)
	assert.NoFileExists(t, archive.path(old))
	assert.FileExists(t, archive.path(r))
}

func TestReviewFormHidesCredentialsWithoutChangingUploads(t *testing.T) {
	var buf bytes.Buffer
	form := multipart.NewWriter(&buf)
	require.NoError(t, form.WriteField("prompt", "hello"))
	require.NoError(t, form.WriteField("api_key", "never include this"))
	file, err := form.CreateFormFile("file", "private.pdf")
	require.NoError(t, err)
	data := []byte("%PDF-1.7\n% sample")
	_, err = file.Write(data)
	require.NoError(t, err)
	require.NoError(t, form.Close())
	body, err := sanitizeReviewBody(form.FormDataContentType(), buf.Bytes())
	require.NoError(t, err)
	assert.NotContains(t, string(body), "never include this")
	client, err := ParseReviewContent(form.FormDataContentType(), body)
	require.NoError(t, err)
	require.Len(t, client.Parts, 2)
	assert.Equal(t, "file", client.Parts[0].Kind)
	assert.Equal(t, data, client.Parts[0].Data)
	assert.Equal(t, "hello", client.Parts[1].Text)
	for _, raw := range []string{
		`{"input":[{"role":"user","content":[{"type":"input_file","file_data":"data:application/pdf;base64,PDF64","filename":"../sample.pdf"}]}]}`,
		`{"messages":[{"role":"user","content":[{"type":"document","source":{"type":"base64","media_type":"application/pdf","data":"PDF64"}}]}]}`,
		`{"contents":[{"role":"user","parts":[{"inlineData":{"mimeType":"application/pdf","data":"PDF64"}}]}]}`,
	} {
		body := strings.Replace(raw, "PDF64", base64.StdEncoding.EncodeToString(data), 1)
		content, err := ParseReviewContent("application/json", []byte(body))
		require.NoError(t, err)
		require.Len(t, content.Parts, 1)
		assert.Equal(t, "file", content.Parts[0].Kind)
		assert.Equal(t, data, content.Parts[0].Data)
		assert.NotContains(t, content.Parts[0].Name, "/")
	}
	p := &reviewPolicy{}
	status, _, err := p.review(t.Context(), client.Parts[:1])
	require.NoError(t, err)
	assert.Equal(t, model.ReviewSkipped, status)
}

func TestReviewStorageMeasuresEncryptedFilesAndClearsOnlySnapshot(t *testing.T) {
	s := setupReview(t)
	db := model.DB
	require.NoError(t, db.AutoMigrate(&model.SystemTaskLock{}))
	cfg := model.ContentReviewSetting{Enabled: true, Scope: "all", RetentionDays: 3, BaseURL: "https://review.example/v1"}
	require.NoError(t, SaveContentReviewSetting(cfg, ReviewCredentials{APIKey: "test-only"}))
	body := []byte(`{"prompt":"` + strings.Repeat("example text", 300) + `"}`)
	captureForReview(t, "old-a", 91, "application/json", body, "")
	captureForReview(t, "old-b", 92, "application/json", body, "")
	archive := s.policy.Load().archive
	old, err := model.GetContentReview("old-a", 1)
	require.NoError(t, err)
	before, err := os.Stat(archive.path(old))
	require.NoError(t, err)
	assert.Equal(t, before.Size(), old.StoredBytes)
	assert.Less(t, old.StoredBytes, old.Size)
	// The old schema has the original length but no archive size.
	require.NoError(t, db.Model(&model.ContentReview{}).Where("request_id = ?", "old-b").
		Updates(map[string]any{"stored_at": 0, "stored_bytes": 0}).Error)
	require.NoError(t, db.Create(&model.Log{RequestId: "old-a", UserId: 91, Type: model.LogTypeConsume, Content: "keep this"}).Error)
	stats, err := ContentReviewStorage(t.Context())
	require.NoError(t, err)
	assert.EqualValues(t, 2, stats.Records)
	assert.Equal(t, 2*before.Size(), stats.StoredBytes)
	unrelated := archive.dir + "/untouched.txt"
	require.NoError(t, os.WriteFile(unrelated, []byte("unrelated"), 0600))
	cfg.Enabled = false
	require.NoError(t, SaveContentReviewSetting(cfg, ReviewCredentials{}))
	task, err := StartReviewCleanup()
	require.NoError(t, err)
	again, err := StartReviewCleanup()
	require.NoError(t, err)
	require.Equal(t, task.TaskID, again.TaskID)
	stats, err = ContentReviewStorage(t.Context())
	require.NoError(t, err)
	require.NotNil(t, stats.Task)
	assert.Equal(t, model.SystemTaskStatusPending, stats.Task.Status)
	var snapshot reviewCleanup
	require.NoError(t, task.DecodePayload(&snapshot))
	cfg.Enabled = true
	require.NoError(t, SaveContentReviewSetting(cfg, ReviewCredentials{}))
	captureForReview(t, "new", 91, "application/json", body, "")
	// Even another archive written within the same second must survive.
	require.NoError(t, db.Model(&model.ContentReview{}).Where("request_id = ?", "new").Update("stored_at", snapshot.Through+1).Error)
	const runner = "test-review-cleanup"
	job, acquired, err := model.ClaimSystemTask(task.ID, task.Type, runner, systemTaskLockUntil())
	require.NoError(t, err)
	require.True(t, acquired)
	reviewCleanupHandler{}.Run(t.Context(), job, runner)
	stats, err = ContentReviewStorage(t.Context())
	require.NoError(t, err)
	require.NotNil(t, stats.Task)
	assert.Equal(t, model.SystemTaskStatusSucceeded, stats.Task.Status)
	assert.EqualValues(t, 1, stats.Records)
	assert.Equal(t, before.Size(), stats.StoredBytes)
	assert.NoFileExists(t, archive.path(old))
	assert.FileExists(t, unrelated)
	assert.FileExists(t, archive.dir+"/.archive-key")
	assert.True(t, ContentReviewSettings().HasKey)
	_, _, _, err = ReadContentReview("old-a")
	require.Error(t, err)
	_, raw, _, err := ReadContentReview("new")
	require.NoError(t, err)
	assert.Equal(t, body, raw)
	var log model.Log
	require.NoError(t, db.Where("request_id = ?", "old-a").First(&log).Error)
	assert.Equal(t, "keep this", log.Content)
}

func TestReviewScopeByRequestedModel(t *testing.T) {
	s := setupReview(t)
	cfg := model.ContentReviewSetting{Enabled: true, Scope: "all", ModelScope: "selected", RetentionDays: 1, AIEnabled: true, BaseURL: "https://review.example/v1", Model: "review-vision"}
	require.Error(t, SaveContentReviewSetting(cfg, ReviewCredentials{}))
	cfg.SelectedModels = []string{"gemini-a", "claude-b", "gemini-a"}
	require.NoError(t, SaveContentReviewSetting(cfg, ReviewCredentials{}))
	require.NoError(t, s.reload())
	assert.Equal(t, []string{"claude-b", "gemini-a"}, ContentReviewSettings().SelectedModels)
	before := ContentReviewSettings().Revision
	captureForReview(t, "alice", 91, "application/json", []byte(`{"model":"claude-b","input":"A"}`), "")
	captureForReview(t, "bob", 92, "application/json", []byte(`{"model":"gemini-a","input":"B"}`), "")
	captureForReview(t, "different", 91, "application/json", []byte(`{"model":"gemini-alpha","input":"C"}`), "")
	captureForReview(t, "review-model", 91, "application/json", []byte(`{"model":"review-vision","input":"D"}`), "")
	captureForReview(t, "unknown", 91, "application/json", []byte(`{"input":"unknown"}`), "")
	var ids []string
	require.NoError(t, model.DB.Model(&model.ContentReview{}).Where("status = ?", model.ReviewQueued).Order("request_id").Pluck("request_id", &ids).Error)
	assert.Equal(t, []string{"alice", "bob"}, ids)
	cfg.SelectedModels = []string{"claude-b"}
	require.NoError(t, SaveContentReviewSetting(cfg, ReviewCredentials{}))
	assert.NotEqual(t, before, ContentReviewSettings().Revision)
	prev, _, _, err := ReadContentReview("bob")
	require.NoError(t, err)
	assert.Equal(t, model.ReviewSkipped, prev.Status)
	cfg.Scope = "user"
	cfg.UserID = 91
	require.NoError(t, SaveContentReviewSetting(cfg, ReviewCredentials{}))
	captureForReview(t, "right-user", 91, "application/json", []byte(`{"model":"claude-b","input":"E"}`), "")
	captureForReview(t, "wrong-user", 92, "application/json", []byte(`{"model":"claude-b","input":"F"}`), "")
	captureForReview(t, "wrong-model", 91, "application/json", []byte(`{"model":"gemini-a","input":"G"}`), "")
	require.NoError(t, model.DB.Model(&model.ContentReview{}).Order("request_id").Pluck("request_id", &ids).Error)
	assert.Equal(t, []string{"alice", "bob", "right-user"}, ids)
	cfg.ModelScope = "all"
	require.NoError(t, SaveContentReviewSetting(cfg, ReviewCredentials{}))
	assert.Empty(t, ContentReviewSettings().SelectedModels)
	captureForReview(t, "after-reset", 91, "application/json", []byte(`{"model":"another","input":"H"}`), "")
	_, _, _, err = ReadContentReview("after-reset")
	require.NoError(t, err)
}

// Requests and their client-facing replies are separate artifacts. Reading
// the request for AI review must never include a response or its headers.
func TestReviewStreamingResponse(t *testing.T) {
	s := setupReview(t)
	require.NoError(t, SaveContentReviewSetting(model.ContentReviewSetting{Enabled: true, Scope: "all", RetentionDays: 1, ModelScope: "selected", SelectedModels: []string{"original"}}, ReviewCredentials{}))
	stream := strings.Join([]string{
		`: keep-alive`,
		`event: response.reasoning_summary_text.delta` + "\r\n" + `data: {"type":"response.reasoning_summary_text.delta","delta":"公开摘要"}`,
		`data: {"type":"response.output_text.delta","delta":"你好"}`,
		`data: {"type":"response.output_text.delta","delta":"，世界"}`,
		`data: {"type":"response.output_text.done","text":"你好，世界"}`,
		`data: {"type":"response.completed","response":{"output":[{"type":"reasoning","encrypted_content":"opaque","summary":[{"type":"summary_text","text":"公开摘要"}]},{"type":"message","role":"assistant","content":[{"type":"output_text","text":"你好，世界"}]}],"metadata":{"api_key":"private-field"}}}`,
		`data: [DONE]`,
	}, "\r\n\r\n") + "\r\n\r\n"
	request := `{"model":"original","input":"hello"}`
	engine := gin.New()
	client := httptest.NewRecorder()
	engine.POST("/v1/responses", func(c *gin.Context) {
		c.Set("id", 91)
		c.Set(common.RequestIdKey, "stream")
		defer common.CleanupBodyStorage(c)
		c.Next()
	}, CaptureContentReview, func(c *gin.Context) {
		c.Set(ReviewModelKey, "original")
		c.Set("original_model", "remapped")
		c.Header("Content-Type", "text/event-stream; charset=utf-8")
		c.Header("Set-Cookie", "private-header")
		n := strings.Index(stream, "你好") + 1
		_, err := c.Writer.Write([]byte(stream[:n]))
		require.NoError(t, err)
		c.Writer.Flush()
		assert.True(t, client.Flushed)
		assert.Equal(t, stream[:n], client.Body.String())
		_, err = c.Writer.WriteString(stream[n:])
		require.NoError(t, err)
	})
	req := httptest.NewRequest("POST", "/v1/responses", strings.NewReader(request))
	req.Header.Set("Content-Type", "application/json")
	engine.ServeHTTP(client, req)
	require.Equal(t, stream, client.Body.String())
	r, raw, _, err := ReadContentReview("stream")
	require.NoError(t, err)
	assert.Equal(t, request, string(raw))
	_, response, err := ReadContentReviewResponse("stream")
	require.NoError(t, err)
	require.NotNil(t, response)
	assert.Equal(t, "text/event-stream", response.MediaType)
	assert.Equal(t, 200, response.Status)
	assert.False(t, response.Partial)
	assert.Equal(t, strings.ReplaceAll(stream, "private-field", "[redacted]"), string(response.Body))
	view := response.Preview()
	assert.Equal(t, "你好，世界", view.Text)
	assert.Equal(t, "公开摘要", view.Summary)
	assert.Empty(t, view.Reasoning)
	assert.NotContains(t, view.Preview, "private-header")
	disk, err := os.ReadFile(s.policy.Load().archive.path(r))
	require.NoError(t, err)
	assert.EqualValues(t, len(disk), r.StoredBytes)
	assert.NotContains(t, string(disk), "你好")
	disk[len(disk)-1] ^= 1
	require.NoError(t, os.WriteFile(s.policy.Load().archive.path(r), disk, 0600))
	_, _, err = ReadContentReviewResponse("stream")
	require.Error(t, err)
	_, raw, _, err = ReadContentReview("stream")
	require.NoError(t, err)
	assert.Equal(t, request, string(raw))
}

func TestReviewReplyPreview(t *testing.T) {
	for _, tc := range []struct {
		name, body, text, reasoning, summary string
		encrypted                            bool
	}{
		{"chat", `{"choices":[{"message":{"role":"assistant","reasoning_content":"thinking","content":"reply"}}]}`, "reply", "thinking", "", false},
		{"chat stream", "data: " + `{"choices":[{"delta":{"reasoning":"plan"}}]}` + "\n\ndata: " + `{"choices":[{"delta":{"content":"yes"}}]}` + "\n\ndata: [DONE]\n\n", "yes", "plan", "", false},
		{"responses encrypted", `{"output":[{"type":"reasoning","summary":[],"encrypted_content":"not-readable"},{"type":"message","content":[{"type":"output_text","text":"reply"}]}]}`, "reply", "", "", true},
		{"responses deltas", "data: " + `{"type":"response.reasoning_text.delta","delta":"plan"}` + "\n\ndata: " + `{"type":"response.output_text.delta","delta":"A"}` + "\n\ndata: " + `{"type":"response.output_text.delta","delta":"B"}` + "\n\n", "AB", "plan", "", false},
		{"claude", `{"content":[{"type":"thinking","thinking":"plan","signature":"ignore"},{"type":"text","text":"reply"}]}`, "reply", "plan", "", false},
		{"claude stream", "data: " + `{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"plan"}}` + "\n\ndata: " + `{"type":"content_block_delta","delta":{"type":"text_delta","text":"reply"}}` + "\n\n", "reply", "plan", "", false},
		{"gemini", `{"candidates":[{"content":{"parts":[{"thought":true,"text":"plan"},{"text":"reply","thoughtSignature":"ignore"}]}}]}`, "reply", "plan", "", false},
		{"tools", `{"output":[{"type":"function_call","arguments":"not a message"}]}`, "", "", "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			mime := "application/json"
			if strings.HasPrefix(tc.body, "data:") {
				mime = "text/event-stream"
			}
			response := ReviewResponse{Status: 200, MediaType: mime, Body: []byte(tc.body)}
			view := response.Preview()
			assert.Equal(t, tc.text, view.Text)
			assert.Equal(t, tc.reasoning, view.Reasoning)
			assert.Equal(t, tc.summary, view.Summary)
			assert.Equal(t, tc.encrypted, view.Encrypted)
		})
	}
}

func TestReviewReplyLargeBodyLegacyAndCleanup(t *testing.T) {
	s := setupReview(t)
	require.NoError(t, SaveContentReviewSetting(model.ContentReviewSetting{Enabled: true, Scope: "all", RetentionDays: 1}, ReviewCredentials{}))
	archive := s.policy.Load().archive
	legacy := &model.ContentReview{RequestID: "old-format", CreatedAt: time.Now().Unix(), UserID: 91, Status: model.ReviewStored, MediaType: "application/json"}
	const old = `{"input":"archived"}`
	require.NoError(t, archive.save(legacy, []byte(old), nil))
	_, reply, err := ReadContentReviewResponse(legacy.RequestID)
	require.NoError(t, err)
	assert.Nil(t, reply)
	_, _, _, err = ReadContentReviewPair(legacy.RequestID)
	require.Error(t, err)
	_, body, _, err := ReadContentReview(legacy.RequestID)
	require.NoError(t, err)
	assert.Equal(t, old, string(body))
	var buf reviewReplyBuffer
	buf.response = ReviewResponse{MediaType: "application/json", Status: 200}
	t.Cleanup(buf.close)
	large := []byte(`{"choices":[{"message":{"content":"` + strings.Repeat("protected private reply", 50000) + `"}}],"token":"private-token"}`)
	buf.appendData(archive, "long", large)
	require.NotNil(t, buf.file)
	tempPath := buf.file.Name()
	encrypted, err := os.ReadFile(tempPath)
	require.NoError(t, err)
	assert.False(t, bytes.Contains(encrypted, []byte("protected private reply")))
	reply = buf.finish(archive, "long")
	assert.False(t, reply.Partial)
	buf.close()
	assert.NoFileExists(t, tempPath)
	r := &model.ContentReview{RequestID: "long", CreatedAt: time.Now().Unix(), UserID: 91, Status: model.ReviewStored, MediaType: "application/json"}
	require.NoError(t, archive.save(r, []byte(old), reply))
	_, reply, err = ReadContentReviewResponse("long")
	require.NoError(t, err)
	require.NotNil(t, reply)
	assert.Equal(t, bytes.ReplaceAll(large, []byte("private-token"), []byte("[redacted]")), reply.Body)
	assert.True(t, reply.Preview().HasMore)
	stats, err := ContentReviewStorage(t.Context())
	require.NoError(t, err)
	assert.Equal(t, legacy.StoredBytes+r.StoredBytes, stats.StoredBytes)
	_, err = archive.purge(t.Context(), reviewRetentionCutoff{storedThrough: r.StoredAt})
	require.NoError(t, err)
	assert.NoFileExists(t, archive.path(r))
	_, _, err = ReadContentReviewResponse("long")
	require.Error(t, err)
}

func TestReviewReplyEventsAndPartialWrites(t *testing.T) {
	setupReview(t)
	require.NoError(t, SaveContentReviewSetting(model.ContentReviewSetting{Enabled: true, Scope: "all", RetentionDays: 1}, ReviewCredentials{}))
	session := gin.New()
	session.POST("/v1/responses", func(c *gin.Context) {
		c.Set("id", 91)
		c.Set(common.RequestIdKey, "socket")
		defer common.CleanupBodyStorage(c)
		c.Next()
	}, CaptureContentReview, func(c *gin.Context) {
		record := ReviewSocketRecorder(c, "demo")
		require.NotNil(t, record)
		record([]byte("{\"type\":\"response.output_text.delta\",\n\"api_key\":\"remove\",\"delta\":\"visible\"}"))
		record(nil)
	})
	req := httptest.NewRequest(http.MethodPost, "/v1/responses", strings.NewReader(`{"model":"demo","input":"hello"}`))
	req.Header.Set("Content-Type", "application/json")
	session.ServeHTTP(httptest.NewRecorder(), req)
	_, reply, err := ReadContentReviewResponse("socket")
	require.NoError(t, err)
	require.NotNil(t, reply)
	assert.Contains(t, string(reply.Body), "[redacted]")
	assert.NotContains(t, string(reply.Body), "remove")
	assert.True(t, reply.Partial)
	assert.Equal(t, "visible", reply.Preview().Text)
}

// The same conversation may be interleaved with unrelated calls, or
// received out of order. A retained reply must belong only to its own ID.
func TestReviewSharedHistoryAndExpiry(t *testing.T) {
	s := setupReview(t)
	require.NoError(t, SaveContentReviewSetting(model.ContentReviewSetting{Enabled: true, Scope: "all", RetentionDays: 2}, ReviewCredentials{}))
	a := s.policy.Load().archive
	base := time.Now().Unix() - 600
	history := strings.Repeat("本文是跨字节的历史记录。", 16000)
	inputs := map[string]string{}
	for i, id := range []string{"one", "other", "five", "three"} {
		uid := 91
		if id == "other" {
			uid = 92
		}
		input := ` { "model":"example", "temperature":0.000,"tag":"` + id + `", "input" : [{"type":"message","role":"user","content":"` + history + `"},{"role":"user","content":"` + id + `"}], "extra":9007199254740993 } `
		inputs[id] = input
		r := &model.ContentReview{RequestID: id, UserID: uid, CreatedAt: base + int64(i), MediaType: "application/json", Status: model.ReviewStored}
		require.NoError(t, a.save(r, []byte(input), &ReviewResponse{Status: 200, MediaType: "text/plain", Body: []byte("answer-" + id)}))
	}
	stats, err := ContentReviewStorage(t.Context())
	require.NoError(t, err)
	assert.EqualValues(t, 4, stats.Records)
	assert.Positive(t, stats.SavedBytes)
	var blocks []model.ContentReviewBlock
	require.NoError(t, model.DB.Find(&blocks).Error)
	require.NotEmpty(t, blocks)
	var one, three int
	for _, b := range blocks {
		if b.RefCount == 1 {
			one++
		} else if b.RefCount == 3 {
			three++
		} else {
			t.Fatalf("unexpected shared reference count %d", b.RefCount)
		}
	}
	assert.Positive(t, one)
	assert.Equal(t, one, three)
	var disk int64
	require.NoError(t, filepath.WalkDir(a.dir, func(path string, entry os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !entry.IsDir() && entry.Name() != ".archive-key" {
			data, e := os.ReadFile(path)
			if e != nil {
				return e
			}
			disk += int64(len(data))
			assert.False(t, bytes.Contains(data, []byte("本文是跨字节")))
		}
		return nil
	}))
	assert.Equal(t, disk, stats.StoredBytes)
	n, err := a.purge(t.Context(), reviewRetentionCutoff{expiredBefore: base + 1})
	require.NoError(t, err)
	assert.Equal(t, 2, n)
	_, _, _, err = ReadContentReview("one")
	require.Error(t, err)
	require.NoError(t, s.reload())
	for _, id := range []string{"three", "five"} {
		_, data, _, e := ReadContentReview(id)
		require.NoError(t, e)
		assert.Equal(t, inputs[id], string(data))
		_, reply, e := ReadContentReviewResponse(id)
		require.NoError(t, e)
		assert.Equal(t, "answer-"+id, string(reply.Body))
	}
	after, err := ContentReviewStorage(t.Context())
	require.NoError(t, err)
	assert.Less(t, after.StoredBytes, stats.StoredBytes)
	assert.Greater(t, after.SavedBytes, int64(0))
	n, err = a.purge(t.Context(), reviewRetentionCutoff{expiredBefore: base + 3})
	require.NoError(t, err)
	require.Equal(t, 2, n)
	after, err = ContentReviewStorage(t.Context())
	require.NoError(t, err)
	assert.Zero(t, after.Records)
	assert.Zero(t, after.StoredBytes)
	assert.Zero(t, after.SavedBytes)
	var count int64
	require.NoError(t, model.DB.Model(&model.ContentReviewBlock{}).Count(&count).Error)
	assert.Zero(t, count)
	require.NoError(t, filepath.WalkDir(a.dir, func(path string, entry os.DirEntry, err error) error {
		if err == nil && !entry.IsDir() {
			assert.Equal(t, ".archive-key", entry.Name())
		}
		return err
	}))
}

func TestReviewResponseLargePreviewAndInterruptedEvents(t *testing.T) {
	text := strings.Repeat("你好，世界。", 22000)
	r := ReviewResponse{MediaType: "application/json", Body: []byte(`{"choices":[{"message":{"content":"` + text + `"}}]}`)}
	before := bytes.Clone(r.Body)
	v := r.Preview()
	assert.True(t, v.HasMore)
	assert.Less(t, len(v.Text), len(text))
	assert.True(t, utf8.ValidString(v.Text))
	assert.True(t, strings.HasPrefix(text, v.Text))
	assert.Equal(t, before, r.Body)
	r = ReviewResponse{MediaType: "text/event-stream", Body: []byte("data: " + `{"type":"response.output_item.done","item":{"type":"message","content":[{"type":"output_text","text":"first"}]}}` + "\n\ndata: " + `{"type":"response.output_text.delta","delta":"first"}` + "\n\ndata: " + `{"type":"response.output_text.delta","delta":" second"}` + "\n\ndata: " + `{"type":"response.incomplete","response":{}}` + "\n\n")}
	v = r.Preview()
	assert.Equal(t, "first second", v.Text)
	assert.True(t, v.Partial)
}

func TestReviewGrowingHistoryAndIndependentResponses(t *testing.T) {
	s := setupReview(t)
	require.NoError(t, SaveContentReviewSetting(model.ContentReviewSetting{Enabled: true, Scope: "all", RetentionDays: 1}, ReviewCredentials{}))
	a := s.policy.Load().archive
	first := `{"role":"user","content":"` + strings.Repeat("测试甲", 2600) + `"}`
	second := `{"role":"user","content":"` + strings.Repeat("测试乙", 4500) + `"}`
	past := &model.ContentReview{UserID: 91, RequestID: "early", MediaType: "application/json", CreatedAt: time.Now().Unix()}
	next := &model.ContentReview{UserID: 91, RequestID: "later", MediaType: "application/json", CreatedAt: time.Now().Unix()}
	require.NoError(t, a.save(past, []byte(`{"messages":[`+first+`]}`), &ReviewResponse{MediaType: "text/plain", Body: []byte("a")}))
	large := []byte(`{"model":"new","messages":[` + first + "," + second + `]}`)
	require.NoError(t, a.save(next, large, &ReviewResponse{MediaType: "text/plain", Body: []byte("b")}))
	require.NotEmpty(t, past.History)
	require.NotEmpty(t, next.History)
	assert.Equal(t, past.History[0], next.History[0])
	require.NoError(t, model.DB.Model(next).UpdateColumn("stored_at", past.StoredAt+1).Error)
	n, err := a.purge(t.Context(), reviewRetentionCutoff{storedThrough: past.StoredAt})
	require.NoError(t, err)
	assert.Equal(t, 1, n)
	_, body, _, err := ReadContentReview("later")
	require.NoError(t, err)
	assert.Equal(t, large, body)
	path, err := reviewBlockPath(past.History[0])
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(filepath.Join(a.dir, path), []byte("corrupt"), 0600))
	_, _, _, err = ReadContentReview("later")
	require.Error(t, err)
	_, reply, err := ReadContentReviewResponse("later")
	require.NoError(t, err)
	require.NotNil(t, reply)
	assert.Equal(t, "b", string(reply.Body))
}

// Appending a small turn to a large history should not store the whole
// final partial megabyte again. The original spelling must still round-trip.
func TestReviewLongConversationAppend(t *testing.T) {
	s := setupReview(t)
	require.NoError(t, SaveContentReviewSetting(model.ContentReviewSetting{Enabled: true, Scope: "all", RetentionDays: 1}, ReviewCredentials{}))
	a := s.policy.Load().archive
	first := `{"role":"user","content":"` + strings.Repeat("分段记录", 160*1024) + `"}`
	more := `,{"role":"assistant","content":"` + strings.Repeat("回复", 3000) + `"}`
	var earlier []string
	for _, turn := range []struct{ id, extra string }{{"old-prefix", ""}, {"new-turn", more}} {
		input := []byte(`{"type":"response.create","response":{"input":[` + first + turn.extra + `]}}`)
		r := &model.ContentReview{RequestID: turn.id, UserID: 91, CreatedAt: time.Now().Unix(), MediaType: "application/json"}
		require.NoError(t, a.save(r, input, &ReviewResponse{MediaType: "text/plain", Body: []byte(turn.id)}))
		got, body, reply, err := ReadContentReviewPair(turn.id)
		require.NoError(t, err)
		require.NotNil(t, reply)
		assert.Equal(t, turn.id, string(reply.Body))
		assert.True(t, bytes.Equal(input, body))
		require.NotEmpty(t, got.History)
		if earlier != nil {
			assert.Subset(t, got.History, earlier, "previously shared history was rewritten")
		}
		earlier = got.History
	}
}

func TestReviewFallsBackWhenHistoryIsUnavailable(t *testing.T) {
	s := setupReview(t)
	require.NoError(t, SaveContentReviewSetting(model.ContentReviewSetting{Enabled: true, Scope: "all", RetentionDays: 1}, ReviewCredentials{}))
	a := s.policy.Load().archive
	require.NoError(t, os.WriteFile(filepath.Join(a.dir, "history"), []byte("unavailable"), 0600))
	body := []byte(`{"contents":[{"role":"user","parts":[{"text":"` + strings.Repeat("long message", 3200) + `"}]}]}`)
	rec := &model.ContentReview{RequestID: "fallback", UserID: 91, MediaType: "application/json", CreatedAt: time.Now().Unix()}
	require.NoError(t, a.save(rec, body, &ReviewResponse{MediaType: "text/plain", Body: []byte("complete")}))
	r, restored, _, err := ReadContentReview("fallback")
	require.NoError(t, err)
	assert.Empty(t, r.History)
	assert.Equal(t, body, restored)
	_, reply, err := ReadContentReviewResponse("fallback")
	require.NoError(t, err)
	require.NotNil(t, reply)
	assert.Equal(t, "complete", string(reply.Body))
}

func TestReviewClientClosesAfterReceivingReply(t *testing.T) {
	setupReview(t)
	require.NoError(t, SaveContentReviewSetting(model.ContentReviewSetting{Enabled: true, Scope: "all", RetentionDays: 1}, ReviewCredentials{}))
	for _, tc := range []struct {
		id, mime, body string
		partial        bool
	}{
		{"json-finished", "application/json", `{"choices":[{"message":{"content":"done"}}]}`, false},
		{"stream-finished", "text/event-stream", "data: " + `{"type":"response.completed","response":{"output":[]}}` + "\n\n", false},
		{"stream-unfinished", "text/event-stream", "data: " + `{"type":"response.output_text.delta","delta":"unfinished"}` + "\n\n", true},
		{"done-sentinel", "text/event-stream", "data: [DONE]\n\n", false},
	} {
		t.Run(tc.id, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			engine := gin.New()
			engine.POST("/v1/responses", func(c *gin.Context) {
				c.Set("id", 91)
				c.Set(common.RequestIdKey, tc.id)
				defer common.CleanupBodyStorage(c)
				c.Next()
			}, CaptureContentReview, func(c *gin.Context) {
				c.Header("Content-Type", tc.mime)
				_, err := c.Writer.WriteString(tc.body)
				require.NoError(t, err)
				cancel() // The peer closes while the gateway finishes accounting.
			})
			req := httptest.NewRequestWithContext(ctx, "POST", "/v1/responses", strings.NewReader(`{"input":"test"}`))
			req.Header.Set("Content-Type", "application/json")
			engine.ServeHTTP(httptest.NewRecorder(), req)
			_, body, reply, err := ReadContentReviewPair(tc.id)
			require.NoError(t, err)
			assert.Equal(t, `{"input":"test"}`, string(body))
			require.NotNil(t, reply)
			assert.Equal(t, tc.body, string(reply.Body))
			assert.Equal(t, tc.partial, reply.Partial)
		})
	}
}
