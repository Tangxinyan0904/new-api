package model

import (
	"cmp"
	"slices"
	"time"

	"github.com/QuantumNous/new-api/common"
	"gorm.io/gorm"
)

const (
	ReviewStored  = "stored"
	ReviewQueued  = "queued"
	ReviewPassed  = "passed"
	ReviewFlagged = "flagged"
	ReviewFailed  = "failed"
	ReviewSkipped = "skipped"
)

// Review settings are separate from the general option map. A manual change of
// destination must never forward the previous provider's key or pending jobs.
type ContentReviewSetting struct {
	ID             int      `json:"-" gorm:"primaryKey"`
	Enabled        bool     `json:"enabled"`
	Scope          string   `json:"scope" gorm:"size:16"`
	UserID         int      `json:"user_id"`
	ModelScope     string   `json:"model_scope" gorm:"size:16"`
	SelectedModels []string `json:"selected_models" gorm:"type:text;serializer:json"`
	RetentionDays  int      `json:"retention_days"`
	AIEnabled      bool     `json:"ai_enabled"`
	BaseURL        string   `json:"base_url" gorm:"type:text"`
	Model          string   `json:"model" gorm:"type:text"`
	Instructions   string   `json:"instructions" gorm:"type:text"`
	KeyCiphertext  string   `json:"-" gorm:"type:text"`
	ArchiveID      string   `json:"-" gorm:"size:64"`
	Revision       string   `json:"-" gorm:"size:64"`
}

func ReadContentReviewSetting() (ContentReviewSetting, error) {
	var cfg ContentReviewSetting
	result := DB.Where("id = ?", 1).Limit(1).Find(&cfg)
	if result.Error == nil && result.RowsAffected == 0 {
		cfg.Scope = "all"
		cfg.RetentionDays = 1
	}
	// Existing installations retained requests for every model.
	if cfg.ModelScope == "" {
		cfg.ModelScope = "all"
	}
	if cfg.SelectedModels == nil {
		cfg.SelectedModels = []string{}
	}
	return cfg, result.Error
}

func (cfg ContentReviewSetting) Includes(userID int) bool {
	return cfg.Enabled && userID > 0 && (cfg.Scope == "all" || (cfg.Scope == "user" && userID == cfg.UserID))
}

func (cfg ContentReviewSetting) IncludesModel(name string) bool {
	if cfg.ModelScope == "all" {
		return true
	}
	if cfg.ModelScope != "selected" || name == "" {
		return false
	}
	_, ok := slices.BinarySearch(cfg.SelectedModels, name)
	return ok
}

func (cfg ContentReviewSetting) Cutoff(now time.Time) int64 {
	return now.Unix() - int64(max(1, cfg.RetentionDays))*86400
}

// Only the small index and work queue live in the main DB, even if usage logs
// are on a different server. One request can have several channel attempts.
type ContentReview struct {
	RequestID string `json:"request_id" gorm:"primaryKey;size:64"`
	UserID    int    `json:"user_id"`
	CreatedAt int64  `json:"created_at" gorm:"index;autoCreateTime:false"`
	Size      int64  `json:"size"`
	// StoredAt (microseconds) is the archive publication time, distinct
	// from the request timestamp. A cleanup does not chase new arrivals.
	StoredAt    int64 `json:"-" gorm:"index:idx_review_storage,priority:1;default:0"`
	StoredBytes int64 `json:"-" gorm:"index:idx_review_storage,priority:2;default:0"`
	// Ordered, user-bound references. A nil manifest denotes an ordinary
	// self-contained request, including files written by older versions.
	History   []string `json:"-" gorm:"type:text;serializer:json"`
	MediaType string   `json:"media_type" gorm:"type:text"`
	Status    string   `json:"status" gorm:"size:16;index:idx_review_due,priority:1"`
	Revision  string   `json:"-" gorm:"size:64;index:idx_review_due,priority:2"`
	DueAt     int64    `json:"-" gorm:"index:idx_review_due,priority:3"`
	Attempts  int      `json:"-"`
	Result    string   `json:"-" gorm:"type:text"`
}

func GetContentReview(id string, since int64) (*ContentReview, error) {
	var r ContentReview
	err := DB.Where("request_id = ? AND created_at > ?", id, since).Take(&r).Error
	return &r, err
}

// A change in scope or destination retires the old queue immediately,
// without a bulk update that would block writes on large installations.
func (r ContentReview) ReviewStatus(revision string) string {
	if r.Status == ReviewQueued && r.Revision != revision {
		return ReviewSkipped
	}
	return r.Status
}

// Attach only status to the explicitly authorized page, never to the raw
// log, self-service views, CSV/NDJSON exports or search indexes.
func AttachContentReviewStatus(logs []*Log, since int64, revision string) error {
	ids := make([]string, 0, len(logs))
	for _, l := range logs {
		if l.RequestId != "" && (l.Type == LogTypeConsume || l.Type == LogTypeError) {
			ids = append(ids, l.RequestId)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	var records []ContentReview
	if err := DB.Select("request_id", "user_id", "status", "revision").Where("request_id IN ? AND created_at > ?", ids, since).Find(&records).Error; err != nil {
		return err
	}
	byID := make(map[string]ContentReview, len(records))
	for _, r := range records {
		byID[r.RequestID] = r
	}
	for _, l := range logs {
		if r, ok := byID[l.RequestId]; ok && r.UserID == l.UserId && (l.Type == LogTypeConsume || l.Type == LogTypeError) {
			l.ReviewStatus = r.ReviewStatus(revision)
		}
	}
	return nil
}

// Use a subquery for shared databases. With separate log storage, intersect
// in bounded batches rather than passing an unbounded IN list across servers.
func queryAdminLogPage(filter LogFilter, start, num int) ([]*Log, int64, error) {
	query, err := filter.apply(LOG_DB)
	if err != nil {
		return nil, 0, err
	}
	order := "logs.created_at desc, logs.id desc"
	clickhouse := common.UsingLogDatabase(common.DatabaseTypeClickHouse)
	if clickhouse {
		order = clickHouseLogOrder("logs.")
	}
	var logs []*Log
	var total int64
	if filter.FlaggedSince > 0 {
		flagged := DB.Model(&ContentReview{}).Where("status = ? AND created_at > ?", ReviewFlagged, filter.FlaggedSince)
		query = query.Where("logs.type IN ?", []int{LogTypeConsume, LogTypeError})
		if DB != LOG_DB {
			var batch []ContentReview
			limit := start + num
			if start < 0 || num < 1 || limit < start {
				return nil, 0, common.NewMessage("Invalid parameters")
			}
			err = flagged.Select("request_id").FindInBatches(&batch, 400, func(_ *gorm.DB, _ int) error {
				ids := make([]string, len(batch))
				for i, r := range batch {
					ids[i] = r.RequestID
				}
				scope := query.Session(&gorm.Session{}).Where("logs.request_id IN ?", ids)
				var count int64
				if err := scope.Model(&Log{}).Count(&count).Error; err != nil {
					return err
				}
				total += count
				if count == 0 {
					return nil
				}
				var page []*Log
				if err := scope.Order(order).Limit(limit).Find(&page).Error; err != nil {
					return err
				}
				logs = append(logs, page...)
				slices.SortFunc(logs, func(a, b *Log) int {
					if a.CreatedAt != b.CreatedAt {
						return cmp.Compare(b.CreatedAt, a.CreatedAt)
					}
					if clickhouse {
						return cmp.Compare(b.RequestId, a.RequestId)
					}
					return cmp.Compare(b.Id, a.Id)
				})
				logs = logs[:min(len(logs), limit)]
				return nil
			}).Error
			return logs[min(start, len(logs)):], total, err
		}
		query = query.Where("logs.request_id IN (?)", flagged.Select("request_id"))
	}
	if err = query.Model(&Log{}).Count(&total).Error; err != nil {
		return nil, 0, err
	}
	err = query.Order(order).Limit(num).Offset(start).Find(&logs).Error
	return logs, total, err
}

// Atomic lease makes simultaneous workers and process restarts safe.
func ClaimContentReview(now, since int64, revision string) (*ContentReview, error) {
	var r ContentReview
	result := DB.Where("status = ? AND revision = ? AND due_at <= ? AND created_at > ?", ReviewQueued, revision, now, since).
		Order("due_at").Limit(1).Find(&r)
	if result.Error != nil || result.RowsAffected == 0 {
		return nil, result.Error
	}
	result = DB.Model(&ContentReview{}).
		Where("request_id = ? AND status = ? AND due_at = ? AND attempts = ?", r.RequestID, ReviewQueued, r.DueAt, r.Attempts).
		Updates(map[string]any{"due_at": now + 180, "attempts": r.Attempts + 1})
	if result.Error != nil || result.RowsAffected == 0 {
		return nil, result.Error
	}
	r.DueAt = now + 180
	r.Attempts++
	return &r, nil
}

func (r *ContentReview) Finish(status, result string, retryAt int64) error {
	return DB.Model(&ContentReview{}).Where("request_id = ? AND status = ? AND attempts = ?", r.RequestID, ReviewQueued, r.Attempts).
		Updates(map[string]any{"status": status, "result": result, "due_at": retryAt}).Error
}
