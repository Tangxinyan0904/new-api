package controller

import (
	"context"
	"errors"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/gin-gonic/gin"
)

const (
	costCollectionInterval = 5 * time.Minute
	costDaySeconds         = int64(24 * 60 * 60)
)

type costDashboard struct {
	// Include current alert settings in the read response only. A change to
	// the comparison baseline must never replace a measured upstream charge.
	Settings          *operation_setting.ChannelCostSetting `json:"settings,omitempty"`
	LogConsumeEnabled bool                                  `json:"log_consume_enabled"`
	AvailableChannels []channelCostChannelRef               `json:"available_channels"`
	Groups            []channelCostGroup                    `json:"groups"`
	Upstream          channelCostReport                     `json:"upstream"`
	Snapshot          *costCollection                       `json:"snapshot"`
}

type costCollection struct {
	TodayStart int64                       `json:"today_start"`
	StartedAt  int64                       `json:"started_at"`
	FinishedAt int64                       `json:"finished_at"`
	NextAt     int64                       `json:"next_at"`
	Runs       []costCollectionRun         `json:"runs"`
	Series     map[string][]costTrendPoint `json:"series"`
	Comparison map[string]costComparison   `json:"comparison"`
}

type costCollectionRun struct {
	StartedAt  int64               `json:"started_at"`
	FinishedAt int64               `json:"finished_at"`
	Accounts   []costAccountStatus `json:"accounts"`
}

type costAccountStatus struct {
	Ref         string          `json:"ref"`
	Name        string          `json:"name"`
	Kind        string          `json:"kind"`
	LastSuccess int64           `json:"last_success_at,omitempty"`
	Error       *common.Message `json:"error,omitempty"`
}

func decodeCostSnapshot(row *model.ChannelCostSnapshot) (costDashboard, error) {
	if row == nil {
		return costDashboard{Upstream: channelCostReport{Channels: []channelUpstreamCostItem{}, Accounts: []costAccount{}}}, nil
	}
	var data costDashboard
	if err := common.Unmarshal(row.Payload, &data); err != nil {
		return costDashboard{}, err
	}
	return data, nil
}

func getCostDashboard(c *gin.Context) {
	ctx := c.Request.Context()
	row, err := model.LatestChannelCostSnapshot(ctx, false)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	data, err := decodeCostSnapshot(row)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	if row == nil {
		// Allow configuration during the initial backfill, but never fabricate
		// zero-valued financial figures or contact an upstream from the read path.
		catalog, err := loadCostCatalog(ctx)
		if err != nil {
			common.ApiError(c, err)
			return
		}
		data = catalog.dashboard(nil)
		data.Upstream = channelCostReport{Channels: []channelUpstreamCostItem{}, Accounts: []costAccount{}}
	}
	settings := currentChannelCostSetting()
	data.Settings = &settings
	common.ApiSuccess(c, data)
}

// Snapshot days are shared across viewers, including overnight when no
// browser is open. The dashboard uses the same UTC+8 dates as the worker.
func costRangesAt(now int64) service.UpstreamCostRanges {
	today := now - (now+8*3600)%costDaySeconds
	return service.UpstreamCostRanges{TodayStart: today, YesterdayStart: today - costDaySeconds,
		WeekStart: today - 6*costDaySeconds, Now: now, Timezone: "Asia/Shanghai"}
}

type channelCostSnapshotHandler struct{}

func (channelCostSnapshotHandler) Type() string            { return model.SystemTaskTypeChannelCost }
func (channelCostSnapshotHandler) Enabled() bool           { return true }
func (channelCostSnapshotHandler) Interval() time.Duration { return costCollectionInterval }
func (channelCostSnapshotHandler) NewPayload() any         { return nil }

func (channelCostSnapshotHandler) Run(ctx context.Context, task *model.SystemTask, runnerID string) {
	counts, err := collectChannelCosts(ctx)
	if err != nil {
		// Never persist DB details, upstream responses or request URLs in system task history.
		finishSystemTaskHandler(task, runnerID, model.SystemTaskStatusFailed, nil, errors.New("Channel cost collection failed"))
		return
	}
	finishSystemTaskHandler(task, runnerID, model.SystemTaskStatusSucceeded, counts, nil)
}

// Writes request an early run. The task runner coalesces concurrent updates;
// normal page views, focus events and sidebar polls cannot enqueue work.
func requestCostCollection() {
	if _, _, err := service.EnqueueSystemTask(model.SystemTaskTypeChannelCost, nil); err != nil {
		common.SysError(common.LogText("failed to schedule channel cost collection"))
	}
}

func collectChannelCosts(ctx context.Context) (map[string]int, error) {
	started := common.GetTimestamp()
	last, err := model.LatestChannelCostSnapshot(ctx, false)
	if err != nil {
		return nil, err
	}
	var lastStart int64
	if last != nil {
		lastStart = last.StartedAt
	}
	old, err := decodeCostSnapshot(last)
	if err != nil {
		return nil, err
	}
	ranges := costRangesAt(started)
	if err := service.RefreshChannelCostRollup(ctx, ranges, lastStart); err != nil {
		return nil, err
	}
	// A first backfill can run into the next hour. Refresh that hour before
	// choosing the bill window, especially when the date changes.
	now := common.GetTimestamp()
	if now/model.ChannelCostBucketSeconds != started/model.ChannelCostBucketSeconds {
		ranges = costRangesAt(now)
		if err := service.RefreshChannelCostRollup(ctx, ranges, started); err != nil {
			return nil, err
		}
	}
	ranges.Now = now
	catalog, err := loadCostCatalog(ctx)
	if err != nil {
		return nil, err
	}
	var buckets []model.ChannelCostHourly
	if err := model.DB.WithContext(ctx).Where("bucket_start >= ? AND bucket_start <= ?", ranges.WeekStart, ranges.Now).Find(&buckets).Error; err != nil {
		return nil, err
	}
	data := catalog.dashboard(model.SumChannelCostBuckets(buckets, ranges.YesterdayStart, ranges.TodayStart))
	billingCtx, cancel := context.WithTimeout(ctx, 4*time.Minute)
	defer cancel()
	data.Upstream, err = catalog.collectUpstream(billingCtx, ranges, old.Upstream.Accounts)
	if err != nil {
		return nil, err
	}
	history, err := model.ChannelCostCheckpoints(ctx, ranges.Now)
	if err != nil {
		return nil, err
	}
	row := costCheckpoint(data, ranges.Now)
	view := &costCollection{TodayStart: ranges.TodayStart, StartedAt: ranges.Now}
	view.Series, view.Comparison = costTrends(ranges, catalog, buckets, history, row)
	failed := 0
	run := costCollectionRun{StartedAt: started, Accounts: make([]costAccountStatus, 0, len(data.Upstream.Accounts))}
	for _, a := range data.Upstream.Accounts {
		name := a.AccountName
		if name == "" {
			name = a.BaseURL
		}
		run.Accounts = append(run.Accounts, costAccountStatus{Ref: a.Ref, Name: name, Kind: a.Kind, LastSuccess: a.LastSuccess, Error: a.Error})
		if a.Error != nil {
			failed++
		}
		if a.Low {
			row.LowCount++
		}
	}
	row.FinishedAt = common.GetTimestamp()
	view.FinishedAt = row.FinishedAt
	view.NextAt = row.FinishedAt + int64(costCollectionInterval/time.Second)
	run.FinishedAt = row.FinishedAt
	view.Runs = []costCollectionRun{run}
	if old.Snapshot != nil {
		prev := old.Snapshot.Runs
		view.Runs = append(view.Runs, prev[:min(5, len(prev))]...)
	}
	data.Snapshot = view
	row.Payload, err = common.Marshal(data)
	if err != nil {
		return nil, err
	}
	if err := model.PublishChannelCostSnapshot(ctx, &row); err != nil {
		return nil, err
	}
	return map[string]int{"accounts": len(data.Upstream.Accounts), "failed_accounts": failed}, nil
}
