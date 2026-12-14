package model

import (
	"database/sql"
	"errors"
	"slices"
	"strings"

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

// ChannelStatusCall is one request outcome. Settlement entries represent
// changes to the charge for a previous call and never reach the visitor.
type ChannelStatusCall struct {
	Id           int
	RequestId    string
	GroupName    string
	ModelName    string
	CreatedAt    int64
	Failed       bool
	StatusCode   int
	UseTime      int64
	Read         int64
	Input        int64
	FirstTokenMs float64
}

type channelStatusOutcome int

const (
	channelCallSucceeded channelStatusOutcome = iota
	channelCallFailed
	channelTaskAdjustment
)

// A consume log can describe a failed stream or an asynchronous price
// adjustment. Use the same distinction when checking for a successful retry.
func channelStatusConsumeOutcome(other string) channelStatusOutcome {
	// Most calls have neither marker. Only decode candidate records, and
	// check the actual fields so text in a log message cannot change status.
	if !strings.Contains(other, `"pre_consumed_quota"`) && !strings.Contains(other, `"failed"`) {
		return channelCallSucceeded
	}
	var fields struct {
		PreConsumedQuota *int `json:"pre_consumed_quota"`
		ActualQuota      *int `json:"actual_quota"`
		StreamStatus     struct {
			ResponseStatus string `json:"response_status"`
		} `json:"stream_status"`
	}
	if common.UnmarshalJsonStr(other, &fields) != nil {
		return channelCallSucceeded
	}
	if fields.PreConsumedQuota != nil && fields.ActualQuota != nil {
		return channelTaskAdjustment
	}
	if fields.StreamStatus.ResponseStatus == "failed" {
		return channelCallFailed
	}
	return channelCallSucceeded
}

// StreamChannelStatusCalls reads request outcomes and usage together. Times
// use (start, end] so the snapshot includes calls logged in the current second.
func StreamChannelStatusCalls(groups, cacheGroups []string, start, end int64, visit func(ChannelStatusCall)) error {
	rows, err := LOG_DB.Model(&Log{}).
		Select("id, COALESCE(request_id, ''), "+logGroupCol+", COALESCE(model_name, ''), created_at, type, COALESCE(use_time, 0), COALESCE(prompt_tokens, 0), is_stream, COALESCE(other, '')").
		Where("created_at > ? AND created_at <= ? AND type IN ?", start, end, []int{LogTypeConsume, LogTypeError}).
		Where(logGroupCol+" IN ?", groups).
		Rows()
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var call ChannelStatusCall
		var logType, promptTokens int
		var stream sql.NullBool
		var other string
		if err := rows.Scan(&call.Id, &call.RequestId, &call.GroupName, &call.ModelName, &call.CreatedAt, &logType, &call.UseTime, &promptTokens, &stream, &other); err != nil {
			return err
		}
		if logType == LogTypeError {
			var fields struct {
				StatusCode int `json:"status_code"`
			}
			_ = common.UnmarshalJsonStr(other, &fields)
			call.Failed, call.StatusCode = true, fields.StatusCode
			visit(call)
			continue
		}
		switch channelStatusConsumeOutcome(other) {
		case channelTaskAdjustment:
			continue
		case channelCallFailed:
			call.Failed = true
		case channelCallSucceeded:
			if stream.Bool || slices.Contains(cacheGroups, call.GroupName) {
				call.Read, call.Input, call.FirstTokenMs = logChannelUsage(promptTokens, other)
				if !stream.Bool {
					call.FirstTokenMs = 0
				}
			}
		}
		visit(call)
	}
	return rows.Err()
}

// SucceededRequestIds checks retries across all groups, including groups
// outside the monitor list, but never beyond this snapshot's end.
func SucceededRequestIds(requestIds []string, start, end int64) (map[string]bool, error) {
	succeeded := make(map[string]bool)
	const batchSize = 500
	for offset := 0; offset < len(requestIds); offset += batchSize {
		batch := requestIds[offset:min(offset+batchSize, len(requestIds))]
		var found []struct {
			RequestId string
			Other     string
		}
		err := LOG_DB.Model(&Log{}).
			Select("request_id, other").
			Where("type = ? AND created_at > ? AND created_at <= ? AND request_id IN ?", LogTypeConsume, start, end, batch).
			Scan(&found).Error
		if err != nil {
			return nil, err
		}
		for _, row := range found {
			if channelStatusConsumeOutcome(row.Other) == channelCallSucceeded {
				succeeded[row.RequestId] = true
			}
		}
	}
	return succeeded, nil
}
