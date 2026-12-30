package service

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"reflect"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/gin-gonic/gin"
	"golang.org/x/sync/semaphore"
)

// ReviewModelKey preserves the requested model before channel selection and retries.
const ReviewModelKey = "content_review_model"
const ReviewCaptureKey = "content_review_attached"

const reviewOriginHeader = "X-New-Api-Review-Origin"

// Bound queued bytes in addition to the number of jobs. A larger upload
// can still run on its own, without reducing the gateway request limit.
const reviewBufferBudget = 64 << 20

type reviewPolicy struct {
	model.ContentReviewSetting
	archive *reviewArchive
}

type capturedRequest struct {
	record model.ContentReview
	body   []byte
	reader io.ReadCloser
	policy *reviewPolicy
	reply  *reviewReplyBuffer
}

func (job *capturedRequest) queuedBytes() int64 {
	return min(job.record.Size+job.reply.size(), reviewBufferBudget)
}

type reviewService struct {
	policy   atomic.Pointer[reviewPolicy]
	mu       sync.Mutex
	captures chan capturedRequest
	buffer   *semaphore.Weighted
	aiBuffer *semaphore.Weighted
	wake     chan struct{}
	queueMu  sync.RWMutex
	running  bool
}

func newReviewService() *reviewService {
	s := &reviewService{
		captures: make(chan capturedRequest, 16),
		buffer:   semaphore.NewWeighted(reviewBufferBudget),
		aiBuffer: semaphore.NewWeighted(reviewBufferBudget),
		wake:     make(chan struct{}, 1),
	}
	s.policy.Store(&reviewPolicy{ContentReviewSetting: model.ContentReviewSetting{Scope: "all", ModelScope: "all", SelectedModels: []string{}, RetentionDays: 1}})
	return s
}

var reviews = newReviewService()

type ContentReviewSnapshot struct {
	model.ContentReviewSetting
	HasKey             bool `json:"has_api_key"`
	StorageUnavailable bool `json:"storage_unavailable,omitempty"`
}

func ContentReviewSettings() ContentReviewSnapshot {
	p := reviews.policy.Load()
	return ContentReviewSnapshot{ContentReviewSetting: p.ContentReviewSetting, HasKey: p.KeyCiphertext != "", StorageUnavailable: p.ID != 0 && p.archive == nil}
}

func (s *reviewService) reload() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	cfg, err := model.ReadContentReviewSetting()
	if err != nil {
		return err
	}
	var archive *reviewArchive
	if cfg.ID != 0 {
		archive, err = openReviewArchive(reviewDirectory(), cfg.ArchiveID)
	}
	s.policy.Store(&reviewPolicy{cfg, archive})
	return err
}

type ReviewCredentials struct {
	APIKey   string `json:"api_key"`
	ClearKey bool   `json:"clear_key"`
}

func SaveContentReviewSetting(cfg model.ContentReviewSetting, credentials ReviewCredentials) error {
	if cfg.RetentionDays < 1 || cfg.RetentionDays > 365 || (cfg.Scope != "all" && cfg.Scope != "user") ||
		len(cfg.Instructions) > 16000 || len(cfg.Model) > 512 || len(credentials.APIKey) > 4096 || strings.ContainsAny(credentials.APIKey, "\r\n") {
		return common.NewMessage("Invalid parameters")
	}
	if cfg.Scope == "all" {
		cfg.UserID = 0
	} else if cfg.Enabled {
		if cfg.UserID <= 0 {
			return common.NewMessage("Select a user to review.")
		}
		if _, err := model.GetUserById(cfg.UserID, false); err != nil {
			return common.NewMessage("User does not exist")
		}
	}
	cfg.Model = strings.TrimSpace(cfg.Model)
	cfg.Instructions = strings.TrimSpace(cfg.Instructions)
	cfg.BaseURL = strings.TrimSpace(cfg.BaseURL)
	cfg.AIEnabled = cfg.Enabled && cfg.AIEnabled
	if cfg.BaseURL != "" {
		endpoint, err := reviewBaseURL(cfg.BaseURL)
		if err != nil {
			return err
		}
		cfg.BaseURL = endpoint
	}
	if cfg.AIEnabled && (cfg.BaseURL == "" || cfg.Model == "") {
		return common.NewMessage("Enter the review API URL and model.")
	}
	reviews.mu.Lock()
	defer reviews.mu.Unlock()
	current, err := model.ReadContentReviewSetting()
	if err != nil {
		return err
	}
	switch cfg.ModelScope {
	case "":
		// An older console must not silently widen a previously selected scope.
		cfg.ModelScope, cfg.SelectedModels = current.ModelScope, current.SelectedModels
	case "all":
		cfg.SelectedModels = []string{}
	case "selected":
		if len(cfg.SelectedModels) == 0 {
			return common.NewMessage("Select at least one model.")
		}
		names := slices.Clone(cfg.SelectedModels)
		for _, name := range names {
			if name == "" || strings.TrimSpace(name) != name {
				return common.NewMessage("Invalid parameters")
			}
		}
		slices.Sort(names)
		cfg.SelectedModels = slices.Compact(names)
		if raw, err := common.Marshal(cfg.SelectedModels); err != nil || len(raw) > 60000 {
			return common.NewMessage("The selected model list is too long.")
		}
	default:
		return common.NewMessage("Invalid parameters")
	}
	a, err := openReviewArchive(reviewDirectory(), current.ArchiveID)
	if err != nil {
		if cfg.Enabled || current.ID == 0 || credentials.APIKey != "" {
			return common.NewMessage("Cannot open the content review storage directory.")
		}
		cfg.ArchiveID = current.ArchiveID
	} else {
		cfg.ArchiveID = a.id
	}
	cfg.ID = 1
	cfg.KeyCiphertext = ""
	if key := strings.TrimSpace(credentials.APIKey); key != "" {
		if cfg.BaseURL == "" {
			return common.NewMessage("Enter the review API URL and model.")
		}
		cfg.KeyCiphertext = a.seal(key, "provider/"+cfg.BaseURL)
	} else if !credentials.ClearKey && cfg.BaseURL == current.BaseURL {
		cfg.KeyCiphertext = current.KeyCiphertext
	}
	cfg.Revision = current.Revision
	// A retention-only change does not affect the scope of consent for queued jobs.
	current.RetentionDays = cfg.RetentionDays
	if !reflect.DeepEqual(cfg, current) {
		cfg.Revision = common.GetUUID()
	}
	if err = model.DB.Save(&cfg).Error; err != nil {
		return err
	}
	reviews.policy.Store(&reviewPolicy{cfg, a})
	select {
	case reviews.wake <- struct{}{}:
	default:
	}
	return nil
}

// Begin after authentication and before any request plugin can rewrite the
// payload. An independent reader survives storage replacement and retry. No
// Gin context, HTTP headers, cookies or query parameters enter the queue.
func CaptureContentReview(c *gin.Context) {
	s := reviews
	marker := c.GetHeader(reviewOriginHeader)
	c.Request.Header.Del(reviewOriginHeader)
	p := s.policy.Load()
	uid := c.GetInt("id")
	if !p.Includes(uid) || p.archive == nil || c.Request.Method == http.MethodGet || c.Request.Method == http.MethodHead ||
		c.Request.Body == nil || c.GetString(common.RequestIdKey) == "" || c.GetBool(ReviewCaptureKey) {
		c.Next()
		return
	}
	storage, err := common.GetBodyStorage(c)
	if err != nil {
		c.Next()
		return
	}
	c.Request.Body = io.NopCloser(storage)
	if storage.Size() == 0 {
		c.Next()
		return
	}
	if marker != "" && p.archive.isOwnReview(marker, storage) {
		c.Next()
		return
	}
	var job capturedRequest
	if storage.IsDisk() {
		job.reader, err = storage.NewReader()
	} else {
		job.body, err = storage.Bytes()
	}
	if err != nil {
		common.SysError(common.LogText("content review capture failed"))
		c.Next()
		return
	}
	c.Set(ReviewCaptureKey, true)
	writer := &reviewResponseWriter{ResponseWriter: c.Writer, ctx: c, policy: p, id: c.GetString(common.RequestIdKey), buffer: &reviewReplyBuffer{}}
	c.Writer = writer
	typ, params, _ := mime.ParseMediaType(c.GetHeader("Content-Type"))
	if typ == "multipart/form-data" {
		typ = mime.FormatMediaType(typ, map[string]string{"boundary": params["boundary"]})
	}
	job.policy = p
	job.record = model.ContentReview{
		RequestID: c.GetString(common.RequestIdKey), UserID: uid, MediaType: typ, Size: storage.Size(),
	}
	defer func() {
		// The distributor has resolved JSON, multipart and path-based models.
		// Match the requested name, never an upstream mapping or the AI reviewer.
		job.reply = writer.detach()
		c.Writer = writer.ResponseWriter
		name := reviewModelName(c)
		current := s.policy.Load()
		if !p.IncludesModel(name) || !current.Includes(uid) || !current.IncludesModel(name) {
			job.reply.close()
			if job.reader != nil {
				_ = job.reader.Close()
			}
			return
		}
		job.record.CreatedAt = time.Now().Unix()
		// Backpressure applies only after the relay has completed. Never drop
		// a body just because other uploads have occupied the writer queue.
		_ = s.buffer.Acquire(context.Background(), job.queuedBytes())
		s.queueMu.RLock()
		running := s.running
		if running {
			s.captures <- job
		}
		s.queueMu.RUnlock()
		if !running {
			s.save(job)
		}
	}()
	c.Next()
}

func (a *reviewArchive) isOwnReview(marker string, storage common.BodyStorage) bool {
	r, err := storage.NewReader()
	if err != nil {
		return false
	}
	defer r.Close()
	h := sha256.New()
	if _, err = io.Copy(h, r); err != nil {
		return false
	}
	now := time.Now().Unix() / 60
	for _, minute := range []int64{now, now - 1} {
		expected := common.GenerateHMACWithKey(a.markerKey, fmt.Sprintf("%d/%x", minute, h.Sum(nil)))
		if hmac.Equal([]byte(marker), []byte(expected)) {
			return true
		}
	}
	return false
}

func (s *reviewService) save(job capturedRequest) {
	defer s.buffer.Release(job.queuedBytes())
	defer job.reply.close()
	if job.reader != nil {
		defer job.reader.Close()
	}
	r := &job.record
	defer func() {
		if recover() != nil {
			common.SysError(common.LogText("content review storage failed for request %s", r.RequestID))
		}
	}()
	r.Status = model.ReviewStored
	if job.policy.AIEnabled {
		r.Status = model.ReviewQueued
		r.Revision = job.policy.Revision
		r.DueAt = r.CreatedAt
	}
	body := job.body
	var err error
	if job.reader != nil {
		body = make([]byte, r.Size)
		_, err = io.ReadFull(job.reader, body)
	}
	if err == nil {
		body, err = sanitizeReviewBody(r.MediaType, body)
	}
	if err == nil && s.policy.Load().archive == nil {
		err = errors.New("unavailable archive")
	}
	if err == nil {
		reply := job.reply.finish(job.policy.archive, r.RequestID)
		err = job.policy.archive.save(r, body, reply)
	}
	if err != nil {
		common.SysError(common.LogText("content review storage failed for request %s", r.RequestID))
		return
	}
	if r.Status == model.ReviewQueued {
		select {
		case s.wake <- struct{}{}:
		default:
		}
	}
}

// Recheck expiry for every view and download even when the cleaner is behind.
func retainedReview(id string) (*reviewPolicy, *model.ContentReview, error) {
	policy := reviews.policy.Load()
	if policy.archive == nil || len(id) == 0 || len(id) > 64 {
		return nil, nil, errors.New("unavailable")
	}
	r, err := model.GetContentReview(id, policy.Cutoff(time.Now()))
	if err != nil {
		return nil, nil, err
	}
	return policy, r, nil
}

func ReadContentReviewResponse(id string) (*model.ContentReview, *ReviewResponse, error) {
	policy, r, err := retainedReview(id)
	if err != nil {
		return nil, nil, err
	}
	reply, err := policy.archive.readResponse(r)
	return r, reply, err
}

// Read the two sections from one authorized, unexpired manifest. A legacy
// request has no paired response and remains available via its body route.
func ReadContentReviewPair(id string) (*model.ContentReview, []byte, *ReviewResponse, error) {
	policy, r, err := retainedReview(id)
	if err != nil {
		return nil, nil, nil, err
	}
	reply, err := policy.archive.readResponse(r)
	if err != nil || reply == nil {
		return nil, nil, nil, errors.New("review response unavailable")
	}
	body, err := policy.archive.read(r)
	return r, body, reply, err
}

func ReadContentReview(id string) (*model.ContentReview, []byte, string, error) {
	policy, r, err := retainedReview(id)
	if err != nil {
		return nil, nil, "", err
	}
	body, err := policy.archive.read(r)
	if err != nil {
		return nil, nil, "", err
	}
	r.Status = r.ReviewStatus(policy.Revision)
	reason, err := policy.archive.open(r.Result, "result/"+r.RequestID)
	return r, body, reason, err
}

// Archive writers drain on shutdown. Pending AI work is durable in the DB
// and can resume on a worker with access to the same mounted directory.
func StartContentReview() func(context.Context) error {
	s := reviews
	if err := s.reload(); err != nil {
		common.SysError(common.LogText("could not load content review settings"))
	}
	ctx, cancel := context.WithCancel(context.Background())
	var group sync.WaitGroup
	s.queueMu.Lock()
	s.running = true
	s.queueMu.Unlock()
	for range 2 {
		group.Go(func() {
			for job := range s.captures {
				s.save(job)
			}
		})
	}
	group.Go(func() {
		refresh := time.NewTicker(5 * time.Second)
		defer refresh.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-refresh.C:
				if err := s.reload(); err != nil {
					common.SysError(common.LogText("could not refresh content review settings"))
				}
			}
		}
	})
	if common.IsMasterNode {
		group.Go(func() {
			timer := time.NewTimer(0)
			defer timer.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-timer.C:
					delay := time.Minute
					p := s.policy.Load()
					if p.archive != nil {
						count, err := p.archive.purge(ctx, reviewRetentionCutoff{expiredBefore: p.Cutoff(time.Now())})
						if err != nil {
							common.SysError(common.LogText("could not purge expired content reviews"))
						}
						if count == reviewPurgeBatch {
							delay = 100 * time.Millisecond
						}
					}
					timer.Reset(delay)
				}
			}
		})
		group.Go(func() { s.dispatchReviews(ctx) })
	}
	return func(deadline context.Context) error {
		cancel()
		done := make(chan struct{})
		go func() {
			s.queueMu.Lock()
			s.running = false
			close(s.captures)
			s.queueMu.Unlock()
			group.Wait()
			close(done)
		}()
		return common.WaitForShutdown(deadline, done)
	}
}

// One dispatcher per master leases work only when a model call can start.
// Higher concurrency does not multiply idle database queries or let workers
// on this node contend for the same request.
func (s *reviewService) dispatchReviews(ctx context.Context) {
	limit := min(64, max(1, common.GetEnvOrDefault("CONTENT_REVIEW_WORKERS", 4)))
	slots := make(chan struct{}, limit)
	var active sync.WaitGroup
	defer active.Wait()
	idle := time.NewTicker(2 * time.Second)
	defer idle.Stop()
	for ctx.Err() == nil {
		p := s.policy.Load()
		if p.Enabled && p.AIEnabled && p.archive != nil {
			select {
			case <-ctx.Done():
				return
			case slots <- struct{}{}:
			}
			now := time.Now()
			r, err := model.ClaimContentReview(now.Unix(), p.Cutoff(now), p.Revision)
			if err != nil {
				common.SysError(common.LogText("could not claim a content review"))
			}
			if r != nil {
				active.Go(func() {
					defer func() { <-slots }()
					if err := s.runReview(ctx, p, r); err != nil {
						common.SysError(common.LogText("could not record content review for request %s", r.RequestID))
					}
				})
				continue
			}
			<-slots
		}
		select {
		case <-ctx.Done():
			return
		case <-s.wake:
		case <-idle.C:
		}
	}
}

func (s *reviewService) runReview(ctx context.Context, p *reviewPolicy, r *model.ContentReview) (err error) {
	defer func() {
		if recover() != nil {
			err = r.Finish(model.ReviewFailed, "", 0)
		}
	}()
	// Complete or release a claim before its lease expires, including any
	// wait for other large inputs. Archive writes have a separate budget.
	ctx, cancel := context.WithTimeout(ctx, 150*time.Second)
	defer cancel()
	weight := min(max(1, r.Size), reviewBufferBudget)
	if err = s.aiBuffer.Acquire(ctx, weight); err != nil {
		return r.Finish(model.ReviewQueued, "", time.Now().Unix()+15)
	}
	defer s.aiBuffer.Release(weight)
	// A new destination, a disabled rule or a narrower scope never inherits
	// old jobs. Do not send old payloads to a newly configured endpoint.
	if p.Revision != r.Revision || !p.Includes(r.UserID) || !p.AIEnabled || r.CreatedAt <= p.Cutoff(time.Now()) {
		return r.Finish(model.ReviewSkipped, "", 0)
	}
	body, err := p.archive.read(r)
	if err != nil {
		return r.Finish(model.ReviewFailed, "", 0)
	}
	content, err := ParseReviewContent(r.MediaType, body)
	if err != nil || content.unresolvedImage {
		return r.Finish(model.ReviewFailed, "", 0)
	}
	if current := s.policy.Load(); current.archive == nil || current.Revision != p.Revision || r.CreatedAt <= current.Cutoff(time.Now()) {
		return r.Finish(model.ReviewSkipped, "", 0)
	}
	status, reason, err := p.review(ctx, content.Parts)
	if err != nil {
		if ctx.Err() != nil || r.Attempts < 3 {
			return r.Finish(model.ReviewQueued, "", time.Now().Unix()+int64(15*r.Attempts))
		}
		return r.Finish(model.ReviewFailed, "", 0)
	}
	if reason != "" {
		reason = p.archive.seal(reason, "result/"+r.RequestID)
	}
	return r.Finish(status, reason, 0)
}
