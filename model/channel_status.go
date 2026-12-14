package model

import (
	"database/sql"
	"errors"

	"github.com/QuantumNous/new-api/common"
	"gorm.io/gorm"
)

var (
	ErrChannelStatusMonitorNotFound = common.NewMessage("Channel monitor not found")
	ErrChannelStatusGroupTaken      = common.NewMessage("This group already has a monitor")
	ErrChannelStatusOrderChanged    = common.NewMessage("The monitor list changed. Refresh and try again.")
)

// ChannelStatusMonitor shows one group on the channel status page. Its status
// comes from the group's call logs; nothing is probed.
type ChannelStatusMonitor struct {
	Id         int    `json:"id"`
	Group      string `json:"group" gorm:"column:group_name;type:varchar(64);not null;uniqueIndex"`
	PublicName string `json:"public_name" gorm:"type:varchar(128);not null"`
	NameColor  string `json:"name_color" gorm:"type:varchar(7)"`
	// PublicEnabled shows the monitor to every user; otherwise only staff see it.
	PublicEnabled bool `json:"public_enabled"`
	// Reuse the legacy threshold column as an on/off flag. Its value never
	// filters requests or affects the token-weighted rate.
	CacheHitThreshold int `json:"cache_hit_threshold" gorm:"default:0"`
	// Display settings apply only after aggregation. A NULL cache cap
	// on pre-existing rows means 100%; an explicit 0 is a valid cap.
	CacheCompensation        float64  `json:"cache_compensation" gorm:"default:0"`
	CacheDisplayCap          *float64 `json:"cache_display_cap"`
	FirstTokenCompensationMs int64    `json:"first_token_compensation_ms" gorm:"default:0"`
	FirstTokenFloorMs        int64    `json:"first_token_floor_ms" gorm:"default:0"`
	// Zero follows the price order. Positive positions are set only by a reorder.
	SortOrder int   `json:"-" gorm:"default:0"`
	CreatedBy int   `json:"created_by"`
	CreatedAt int64 `json:"created_at"`
	UpdatedAt int64 `json:"updated_at"`
}

func (monitor ChannelStatusMonitor) CacheEnabled() bool {
	return monitor.CacheHitThreshold > 0
}

func (monitor ChannelStatusMonitor) EffectiveCacheDisplayCap() float64 {
	if monitor.CacheDisplayCap == nil {
		return 100
	}
	return *monitor.CacheDisplayCap
}

// ListChannelStatusMonitors returns the monitors in creation order, only the
// public ones unless includePrivate is set.
func ListChannelStatusMonitors(includePrivate bool) ([]ChannelStatusMonitor, error) {
	query := DB.Order("id ASC")
	if !includePrivate {
		query = query.Where("public_enabled = ?", true)
	}
	monitors := make([]ChannelStatusMonitor, 0)
	err := query.Find(&monitors).Error
	return monitors, err
}

// GetChannelStatusMonitor returns a monitor, or ErrChannelStatusMonitorNotFound
// when it does not exist or is private and includePrivate is not set.
func GetChannelStatusMonitor(id int, includePrivate bool) (*ChannelStatusMonitor, error) {
	var monitor ChannelStatusMonitor
	err := DB.Where("id = ?", id).First(&monitor).Error
	if errors.Is(err, gorm.ErrRecordNotFound) || (err == nil && !monitor.PublicEnabled && !includePrivate) {
		return nil, ErrChannelStatusMonitorNotFound
	}
	if err != nil {
		return nil, err
	}
	return &monitor, nil
}

// SaveChannelStatusMonitor creates the monitor, or updates it when it has an
// id. A group can have only one monitor.
func SaveChannelStatusMonitor(monitor *ChannelStatusMonitor) error {
	var taken int64
	if err := DB.Model(&ChannelStatusMonitor{}).Where("group_name = ? AND id <> ?", monitor.Group, monitor.Id).Count(&taken).Error; err != nil {
		return err
	}
	if taken > 0 {
		return ErrChannelStatusGroupTaken
	}
	monitor.UpdatedAt = common.GetTimestamp()
	if monitor.Id == 0 {
		monitor.CreatedAt = monitor.UpdatedAt
		return DB.Create(monitor).Error
	}
	result := DB.Model(&ChannelStatusMonitor{}).Where("id = ?", monitor.Id).
		Select("group_name", "public_name", "name_color", "public_enabled", "cache_hit_threshold",
			"cache_compensation", "cache_display_cap", "first_token_compensation_ms", "first_token_floor_ms", "updated_at").
		Updates(monitor)
	if result.Error == nil && result.RowsAffected == 0 {
		return ErrChannelStatusMonitorNotFound
	}
	return result.Error
}

// SetChannelStatusOrder replaces the full order atomically. A stale editor
// must not drop monitors added by another admin. An empty list restores pricing.
func SetChannelStatusOrder(ids []int) error {
	positions := make(map[int]int, len(ids))
	for i, id := range ids {
		if id <= 0 || positions[id] != 0 {
			return ErrChannelStatusOrderChanged
		}
		positions[id] = i + 1
	}
	return DB.Transaction(func(tx *gorm.DB) error {
		var monitors []ChannelStatusMonitor
		if err := lockForUpdate(tx).Select("id", "sort_order").Order("id ASC").Find(&monitors).Error; err != nil {
			return err
		}
		if len(ids) > 0 && len(monitors) != len(ids) {
			return ErrChannelStatusOrderChanged
		}
		for _, monitor := range monitors {
			position := positions[monitor.Id]
			if len(ids) > 0 && position == 0 {
				return ErrChannelStatusOrderChanged
			}
			if position == monitor.SortOrder {
				continue
			}
			if err := tx.Model(&ChannelStatusMonitor{}).Where("id = ?", monitor.Id).UpdateColumn("sort_order", position).Error; err != nil {
				return err
			}
		}
		return nil
	})
}

func DeleteChannelStatusMonitor(id int) error {
	result := DB.Where("id = ?", id).Delete(&ChannelStatusMonitor{})
	if result.Error == nil && result.RowsAffected == 0 {
		return ErrChannelStatusMonitorNotFound
	}
	return result.Error
}

// ChannelStatusSuccessRow counts the successful calls of one group and model.
type ChannelStatusSuccessRow struct {
	GroupName string
	ModelName string
	Count     int64
	// UseTime is the summed duration in seconds.
	UseTime int64
}

// CountChannelStatusSuccesses counts the consume logs of groups created in
// [start, end), per group and model.
func CountChannelStatusSuccesses(groups []string, start, end int64) ([]ChannelStatusSuccessRow, error) {
	rows := make([]ChannelStatusSuccessRow, 0)
	err := LOG_DB.Model(&Log{}).
		Select(logGroupCol+" AS group_name, model_name, COUNT(*) AS count, COALESCE(SUM(use_time), 0) AS use_time").
		Where("created_at >= ? AND created_at < ? AND type = ?", start, end, LogTypeConsume).
		Where(logGroupCol+" IN ?", groups).
		Group(logGroupCol + ", model_name").
		Scan(&rows).Error
	return rows, err
}

// StreamChannelStatusUsage reads cache tokens and first-token latency in one
// pass. Groups without cache statistics only need their streaming calls.
func StreamChannelStatusUsage(groups, cacheGroups []string, start, end int64, visit func(group, modelName string, read, input int64, firstTokenMs float64)) error {
	query := LOG_DB.Model(&Log{}).
		Select(logGroupCol+", COALESCE(model_name, ''), COALESCE(prompt_tokens, 0), is_stream, COALESCE(other, '')").
		Where("created_at >= ? AND created_at < ? AND type = ?", start, end, LogTypeConsume).
		Where(logGroupCol+" IN ?", groups)
	if len(cacheGroups) == 0 {
		query = query.Where("is_stream = ?", true)
	} else if len(cacheGroups) < len(groups) {
		query = query.Where("(is_stream = ? OR "+logGroupCol+" IN ?)", true, cacheGroups)
	}
	rows, err := query.Rows()
	if err != nil {
		return err
	}
	defer rows.Close()
	var group, modelName, other string
	var promptTokens int
	var stream sql.NullBool
	for rows.Next() {
		if err := rows.Scan(&group, &modelName, &promptTokens, &stream, &other); err != nil {
			return err
		}
		read, input, first := logChannelUsage(promptTokens, other)
		if !stream.Bool {
			first = 0
		}
		if input > 0 || first > 0 {
			visit(group, modelName, read, input, first)
		}
	}
	return rows.Err()
}

// ChannelStatusErrorRow is one failed upstream attempt.
type ChannelStatusErrorRow struct {
	Id        int
	RequestId string
	GroupName string
	ModelName string
	CreatedAt int64
	Other     string
}

// ListChannelStatusErrors returns the error logs of groups created in
// [start, end).
func ListChannelStatusErrors(groups []string, start, end int64) ([]ChannelStatusErrorRow, error) {
	rows := make([]ChannelStatusErrorRow, 0)
	err := LOG_DB.Model(&Log{}).
		Select("id, request_id, "+logGroupCol+" AS group_name, model_name, created_at, other").
		Where("created_at >= ? AND created_at < ? AND type = ?", start, end, LogTypeError).
		Where(logGroupCol+" IN ?", groups).
		Scan(&rows).Error
	return rows, err
}

// SucceededRequestIds returns which of requestIds have a consume log created
// at or after since, so a retried request that succeeded is not a failure.
func SucceededRequestIds(requestIds []string, since int64) (map[string]bool, error) {
	succeeded := make(map[string]bool)
	const batchSize = 500
	for start := 0; start < len(requestIds); start += batchSize {
		batch := requestIds[start:min(start+batchSize, len(requestIds))]
		var found []string
		err := LOG_DB.Model(&Log{}).
			Where("type = ? AND created_at >= ? AND request_id IN ?", LogTypeConsume, since, batch).
			Distinct().Pluck("request_id", &found).Error
		if err != nil {
			return nil, err
		}
		for _, id := range found {
			succeeded[id] = true
		}
	}
	return succeeded, nil
}
