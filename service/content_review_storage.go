package service

import (
	"context"
	"errors"
	"os"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"gorm.io/gorm"
)

type ReviewStorage struct {
	Records     int64                     `json:"records"`
	SavedBytes  int64                     `json:"saved_bytes"`
	StoredBytes int64                     `json:"stored_bytes"`
	Task        *model.SystemTaskResponse `json:"task,omitempty" gorm:"-"`
}

// Check the live volume before starting a destructive operation. Never let
// an empty or incorrect mount be mistaken for an already cleared archive.
func currentReviewArchive() (*reviewArchive, error) {
	cfg, err := model.ReadContentReviewSetting()
	if err != nil {
		return nil, err
	}
	if cfg.ArchiveID == "" {
		return nil, common.NewMessage("Cannot open the content review storage directory.")
	}
	archive, err := openReviewArchive(reviewDirectory(), cfg.ArchiveID)
	if err != nil {
		return nil, common.NewMessage("Cannot open the content review storage directory.")
	}
	return archive, nil
}

func ContentReviewStorage(ctx context.Context) (ReviewStorage, error) {
	var stats ReviewStorage
	if reviews.policy.Load().ID == 0 {
		return stats, nil
	}
	task, err := model.GetLatestSystemTask(model.SystemTaskTypeReviewCleanup)
	if err != nil {
		return stats, err
	}
	if task != nil {
		// While a cleanup is running, the settings page only polls progress.
		if task.Status == model.SystemTaskStatusPending || task.Status == model.SystemTaskStatusRunning {
			info := task.ToResponse()
			stats.Task = &info
			return stats, nil
		}
	}
	archive, err := currentReviewArchive()
	if err != nil {
		return stats, err
	}
	db := model.DB.WithContext(ctx)
	err = db.Model(&model.ContentReview{}).
		Select("COUNT(*) AS records, COALESCE(SUM(stored_bytes), 0) AS stored_bytes").
		Scan(&stats).Error
	if task != nil {
		info := task.ToResponse()
		stats.Task = &info
	}
	if err != nil {
		return stats, err
	}
	var shared struct{ StoredBytes, SavedBytes int64 }
	err = db.Model(&model.ContentReviewBlock{}).
		Select(`COALESCE(SUM(stored_bytes), 0) AS stored_bytes,
    COALESCE(SUM(CASE WHEN ref_count > 1 THEN (ref_count - 1) * stored_bytes ELSE 0 END), 0) AS saved_bytes`).
		Scan(&shared).Error
	stats.StoredBytes += shared.StoredBytes
	stats.SavedBytes = shared.SavedBytes
	if err != nil || stats.Records == 0 {
		return stats, err
	}

	// Only pre-upgrade rows lack a byte count. Never inflate the displayed
	// size by falling back to the uncompressed request length.
	var legacy []model.ContentReview
	err = db.Where("stored_at = 0 AND stored_bytes = 0").Select("request_id", "created_at").FindInBatches(&legacy, reviewPurgeBatch, func(_ *gorm.DB, _ int) error {
		root, err := os.OpenRoot(archive.dir)
		if err != nil {
			return err
		}
		defer root.Close()
		for i := range legacy {
			if err := ctx.Err(); err != nil {
				return err
			}
			info, err := root.Stat(relativeReviewPath(&legacy[i]))
			if errors.Is(err, os.ErrNotExist) {
				continue
			}
			if err != nil {
				return err
			}
			stats.StoredBytes += info.Size()
		}
		return nil
	}).Error
	return stats, err
}

type reviewCleanup struct {
	Through int64 `json:"through"`
}

func StartReviewCleanup() (*model.SystemTask, error) {
	if _, err := currentReviewArchive(); err != nil {
		return nil, err
	}
	task, _, err := EnqueueSystemTask(model.SystemTaskTypeReviewCleanup, reviewCleanup{Through: time.Now().UnixMicro()})
	return task, err
}

type reviewCleanupHandler struct{}

func init() { RegisterSystemTaskHandler(reviewCleanupHandler{}) }

func (reviewCleanupHandler) Type() string { return model.SystemTaskTypeReviewCleanup }

func (reviewCleanupHandler) Run(ctx context.Context, task *model.SystemTask, runnerID string) {
	var payload reviewCleanup
	if err := task.DecodePayload(&payload); err != nil || payload.Through <= 0 {
		failSystemTask(task, runnerID, common.NewMessage("Invalid parameters"))
		return
	}
	archive, err := currentReviewArchive()
	if err != nil {
		failSystemTask(task, runnerID, err)
		return
	}
	var total int64
	if err := model.DB.WithContext(ctx).Model(&model.ContentReview{}).Where("stored_at <= ?", payload.Through).Count(&total).Error; err != nil {
		failSystemTask(task, runnerID, err)
		return
	}
	report := NewSystemTaskProgressReporter(task, runnerID)
	report(0, int(total))
	removed := 0
	for {
		n, err := archive.purge(ctx, reviewRetentionCutoff{storedThrough: payload.Through})
		if err != nil {
			failSystemTask(task, runnerID, common.NewMessage("Could not clear all retained requests. Check storage access and retry."))
			return
		}
		removed += n
		if n < reviewPurgeBatch {
			// The scheduled retention cleanup can remove rows from the same
			// batch. Confirm the snapshot is empty before reporting success.
			var left int64
			if err := model.DB.WithContext(ctx).Model(&model.ContentReview{}).Where("stored_at <= ?", payload.Through).Limit(1).Select("1").Scan(&left).Error; err != nil {
				failSystemTask(task, runnerID, err)
				return
			}
			if left == 0 {
				break
			}
		}
		report(removed, int(total))
	}
	report(removed, removed)
	result := LogCleanupResult{DeletedCount: int64(removed)}
	if err := model.FinishSystemTask(task.TaskID, runnerID, model.SystemTaskStatusSucceeded, result, ""); err != nil {
		logSystemTaskLockError(ctx, task, err)
	}
}
