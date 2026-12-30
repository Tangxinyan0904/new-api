package model

import (
	"context"
	"errors"
	"maps"
	"slices"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// RefCount counts retaining requests, not occurrences inside a request.
// A zero-ref row survives until its file has been successfully removed.
type ContentReviewBlock struct {
	Digest      string `gorm:"primaryKey;size:64"`
	RefCount    int64  `gorm:"index"`
	StoredBytes int64
}

const historyBatch = 200

// Publish the manifest and acquire its references in one transaction. An
// upsert against each digest serializes this with other nodes and the
// collector. Always acquire keys in the same order across conversations.
func StoreContentReview(r *ContentReview, materialize func(string) (int64, error)) error {
	if len(r.History) == 0 {
		r.StoredAt = time.Now().UnixMicro()
		return DB.Create(r).Error
	}
	keys := slices.Clone(r.History)
	slices.Sort(keys)
	keys = slices.Compact(keys)
	blocks := make([]ContentReviewBlock, len(keys))
	for i, id := range keys {
		blocks[i].Digest = id
	}
	// A zero-ref reservation is committed before the file is created.
	// A failed publication can therefore be cleaned up after a crash.
	lostReservation := errors.New("review block reservation was collected")
	for range 3 {
		if err := DB.Clauses(clause.OnConflict{DoNothing: true}).CreateInBatches(&blocks, historyBatch).Error; err != nil {
			return err
		}
		err := DB.Transaction(func(tx *gorm.DB) error {
			result := tx.Model(&ContentReviewBlock{}).Where("digest IN ?", keys).UpdateColumn("ref_count", gorm.Expr("ref_count + 1"))
			if result.Error != nil {
				return result.Error
			}
			if result.RowsAffected != int64(len(keys)) {
				return lostReservation
			}
			var first []string
			if err := tx.Model(&ContentReviewBlock{}).Where("digest IN ? AND ref_count = 1", keys).Pluck("digest", &first).Error; err != nil {
				return err
			}
			for _, id := range first {
				n, err := materialize(id)
				if err != nil {
					return err
				}
				if err = tx.Model(&ContentReviewBlock{}).Where("digest = ?", id).UpdateColumn("stored_bytes", n).Error; err != nil {
					return err
				}
			}
			r.StoredAt = time.Now().UnixMicro()
			return tx.Create(r).Error
		})
		if !errors.Is(err, lostReservation) {
			return err
		}
	}
	return lostReservation
}

// A manual clear can overlap the scheduled expiration worker. Only rows
// still in the locked snapshot may release references.
func RemoveContentReviewRecords(ctx context.Context, ids []string, through, expiredBefore int64) (int64, error) {
	var removed int64
	err := DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var rows []ContentReview
		q := tx.Where("request_id IN ?", ids)
		if through > 0 {
			q = q.Where("stored_at <= ?", through)
		} else {
			q = q.Where("created_at <= ?", expiredBefore)
		}
		if err := lockForUpdate(q).Select("request_id", "history").Order("request_id").Find(&rows).Error; err != nil {
			return err
		}
		if len(rows) == 0 {
			return nil
		}
		keys := make([]string, len(rows))
		released := map[string]int{}
		for i, row := range rows {
			keys[i] = row.RequestID
			slices.Sort(row.History)
			for _, id := range slices.Compact(row.History) {
				released[id]++
			}
		}
		result := tx.Where("request_id IN ?", keys).Delete(&ContentReview{})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != int64(len(rows)) {
			return errors.New("review cleanup snapshot changed")
		}
		removed = result.RowsAffected
		// Most blocks occur once per batch. Group equal decrements instead of
		// performing one database round-trip for every block of every request.
		byCount := map[int][]string{}
		for _, id := range slices.Sorted(maps.Keys(released)) {
			n := released[id]
			byCount[n] = append(byCount[n], id)
		}
		for _, count := range slices.Sorted(maps.Keys(byCount)) {
			for batch := range slices.Chunk(byCount[count], historyBatch) {
				updated := tx.Model(&ContentReviewBlock{}).Where("digest IN ? AND ref_count >= ?", batch, count).
					UpdateColumn("ref_count", gorm.Expr("ref_count - ?", count))
				if updated.Error != nil {
					return updated.Error
				}
				if updated.RowsAffected != int64(len(batch)) {
					return errors.New("invalid review history reference count")
				}
			}
		}
		return nil
	})
	return removed, err
}

// Lock and delete the database rows before unlinking files. A new writer
// either already owns a reference or must publish the block again after
// this transaction. A failed unlink rolls back to a retryable zero-ref row.
func PurgeUnusedReviewBlocks(ctx context.Context, remove func(string) error) error {
	for {
		var keys []string
		err := DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			if err := lockForUpdate(tx).Model(&ContentReviewBlock{}).Where("ref_count = 0").Order("digest").Limit(historyBatch).Pluck("digest", &keys).Error; err != nil {
				return err
			}
			if len(keys) == 0 {
				return nil
			}
			result := tx.Where("digest IN ? AND ref_count = 0", keys).Delete(&ContentReviewBlock{})
			if result.Error != nil {
				return result.Error
			}
			if result.RowsAffected != int64(len(keys)) {
				return errors.New("review history cleanup snapshot changed")
			}
			for _, id := range keys {
				if err := remove(id); err != nil {
					return err
				}
			}
			return nil
		})
		if err != nil || len(keys) < historyBatch {
			return err
		}
	}
}
