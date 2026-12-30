package service

import (
	"bytes"
	"encoding/base64"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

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
	require.NoError(t, db.AutoMigrate(&model.User{}, &model.ContentReview{}, &model.ContentReviewSetting{}, &model.Log{}))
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
	disk[len(disk)-1] ^= 1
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
	for _, private := range []string{"gateway-credential", "private-system", "private-output", "customer-model", "not-retained"} {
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
	require.NoError(t, archive.save(old, body))
	_, _, _, err = ReadContentReview("expires")
	require.Error(t, err)
	assert.FileExists(t, archive.path(old))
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
	require.NoError(t, db.AutoMigrate(&model.SystemTask{}, &model.SystemTaskLock{}))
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
