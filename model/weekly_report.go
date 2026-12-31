package model

import (
	"context"
	"math"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/QuantumNous/new-api/setting/ratio_setting"
	"gorm.io/gorm"
)

// WeeklyReport contains only the viewer's shareable statistics. Both volume
// figures cover the same Beijing calendar week, including the current day.
type WeeklyReport struct {
	StartTime      int64    `json:"start_time"`
	EndTime        int64    `json:"end_time"`
	Calls          int64    `json:"calls"`
	Tokens         int64    `json:"tokens"`
	Model          string   `json:"model"`
	Group          string   `json:"group"`
	Ratio          *float64 `json:"ratio"`
	OfficialRatio  *float64 `json:"official_ratio"`
	SavingsPercent *float64 `json:"savings_percent"`
}

func GetWeeklyReport(ctx context.Context, userID int, userGroup string, now time.Time) (*WeeklyReport, error) {
	midnight := ActivityDayStart(now.Unix())
	weekday := now.In(time.FixedZone("CST", 8*60*60)).Weekday()
	start := midnight - int64((weekday+6)%7)*ActivityDaySeconds
	report := &WeeklyReport{StartTime: start, EndTime: start + 7*ActivityDaySeconds - 1}
	logs := LOG_DB.WithContext(ctx).Model(&Log{}).
		Where("user_id = ? AND type = ? AND created_at >= ? AND created_at <= ?", userID, LogTypeConsume, start, now.Unix()).
		Session(&gorm.Session{})
	var pairs []struct {
		ModelName string
		UseGroup  string
		Calls     int64
		Tokens    int64
	}
	err := logs.Select("model_name, " + logGroupCol + " AS use_group, COUNT(*) AS calls, " +
		"SUM(COALESCE(prompt_tokens, 0)) + SUM(COALESCE(completion_tokens, 0)) AS tokens").
		Group("model_name, " + logGroupCol).Scan(&pairs).Error
	if err != nil {
		return nil, err
	}

	// Rank the model across all groups first. A single busy pair can otherwise
	// outrank a more frequently used model split across several groups.
	modelCalls := make(map[string]int64)
	for _, pair := range pairs {
		report.Calls += pair.Calls
		report.Tokens += pair.Tokens
		if pair.ModelName != "" {
			modelCalls[pair.ModelName] += pair.Calls
		}
	}
	var mostCalls int64
	for name, calls := range modelCalls {
		if calls > mostCalls || (calls == mostCalls && name < report.Model) {
			report.Model, mostCalls = name, calls
		}
	}
	if report.Model == "" {
		return report, nil
	}
	var groupCalls int64
	for _, pair := range pairs {
		if pair.ModelName == report.Model && (pair.Calls > groupCalls || (pair.Calls == groupCalls && pair.UseGroup < report.Group)) {
			report.Group, groupCalls = pair.UseGroup, pair.Calls
		}
	}
	if report.Group == "" {
		return report, nil
	}

	// Only read the latest pricing snapshot for the winning pair. Never scan
	// the whole week's JSON or expose private log metadata to the client.
	order := "created_at DESC, id DESC"
	if common.UsingLogDatabase(common.DatabaseTypeClickHouse) {
		order = clickHouseLogOrder("")
	}
	var latest Log
	err = logs.Select("other").Where("model_name = ? AND "+logGroupCol+" = ?", report.Model, report.Group).
		Order(order).Limit(1).Find(&latest).Error
	if err != nil {
		return nil, err
	}
	ratio, ok := loggedGroupRatio(latest.Other, true)
	if !ok {
		visible, _ := ratio_setting.GetVisibleGroupRatios(userGroup, map[string]string{report.Group: ""})
		ratio, ok = visible[report.Group]
	}
	if !ok || ratio < 0 || math.IsNaN(ratio) || math.IsInf(ratio, 0) {
		return report, nil
	}

	report.Ratio = &ratio
	base := 1.0
	if !strings.Contains(report.Group, "国模") {
		common.OptionMapRWMutex.RLock()
		base = operation_setting.USDExchangeRate
		common.OptionMapRWMutex.RUnlock()
	}
	if base > 0 && !math.IsInf(base, 0) {
		saved := math.Round((1-ratio/base)*10000) / 100
		if !math.IsInf(saved, 0) {
			report.OfficialRatio, report.SavingsPercent = &base, &saved
		}
	}
	return report, nil
}
