package model

import (
	"context"
	"time"

	"gorm.io/gorm"
)

// Only the most recent sample carries the dashboard payload. Earlier samples
// retain numeric checkpoints for two consecutive seven-day comparisons.
type ChannelCostSnapshot struct {
	ID            int64 `gorm:"primaryKey"`
	StartedAt     int64 `gorm:"index"`
	FinishedAt    int64
	TodayUsed     int64
	YesterdayUsed int64
	WeekUsed      int64
	TodayCost     float64
	YesterdayCost float64
	WeekCost      float64
	Estimated     bool
	LowCount      int
	Payload       []byte
}

const channelCostHistorySeconds = int64(15 * 24 * time.Hour / time.Second)

func LatestChannelCostSnapshot(ctx context.Context, countOnly bool) (*ChannelCostSnapshot, error) {
	var row ChannelCostSnapshot
	q := DB.WithContext(ctx).Order("id DESC").Limit(1)
	if countOnly {
		q = q.Select("id", "low_count", "finished_at")
	}
	if err := q.Find(&row).Error; err != nil {
		return nil, err
	}
	if row.ID == 0 {
		return nil, nil
	}
	return &row, nil
}

func ChannelCostCheckpoints(ctx context.Context, now int64) ([]ChannelCostSnapshot, error) {
	var rows []ChannelCostSnapshot
	err := DB.WithContext(ctx).Omit("payload").Where("started_at >= ?", now-channelCostHistorySeconds).
		Order("started_at, id").Find(&rows).Error
	return rows, err
}

// Publish one immutable, complete report. A cancelled or superseded task
// cannot erase the last available result, even if its upstream requests finish late.
func PublishChannelCostSnapshot(ctx context.Context, row *ChannelCostSnapshot) error {
	return DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var prior ChannelCostSnapshot
		if err := lockForUpdate(tx).Select("id", "started_at").Order("id DESC").Limit(1).Find(&prior).Error; err != nil {
			return err
		}
		if prior.ID != 0 && prior.StartedAt > row.StartedAt {
			return nil
		}
		if err := tx.Create(row).Error; err != nil {
			return err
		}
		if prior.ID != 0 {
			if err := tx.Model(&ChannelCostSnapshot{}).Where("id = ?", prior.ID).UpdateColumn("payload", nil).Error; err != nil {
				return err
			}
		}
		return tx.Where("started_at < ?", row.StartedAt-channelCostHistorySeconds).Delete(&ChannelCostSnapshot{}).Error
	})
}
