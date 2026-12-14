package service

import (
	"maps"
	"slices"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/model"
)

const (
	// ChannelStatusWindowSeconds is how far back the status page looks.
	ChannelStatusWindowSeconds = 3600
	// ChannelStatusBucketSeconds is the width of one timeline bucket.
	ChannelStatusBucketSeconds = 300
	channelStatusBucketCount   = ChannelStatusWindowSeconds / ChannelStatusBucketSeconds

	channelStatusOperationalRate = 90.0
	channelStatusDegradedRate    = 50.0
	channelStatusCacheTTL        = time.Minute
	// channelStatusClosedDelaySeconds is how long after a bucket ends its
	// metrics are cached, allowing for clock skew between nodes.
	channelStatusClosedDelaySeconds = 60

	ChannelStatusOperational = "operational"
	ChannelStatusDegraded    = "degraded"
	ChannelStatusFailed      = "failed"
	ChannelStatusUnknown     = "unknown"
)

var (
	channelStatusNow     = time.Now
	channelStatusCacheMu sync.Mutex
	channelStatusCache   *ChannelStatusSnapshot
	// Guarded by channelStatusCacheMu.
	channelStatusClosedCache = map[int64]channelStatusBucketCache{}
)

// Closed five-minute slices stay on clock boundaries. Raw totals per second
// let the display bars slide without rereading logs or keeping their payloads.
type channelStatusBucketCache struct {
	Groups      []string
	CacheGroups []string
	Samples     map[channelStatusCacheKey]channelStatusSample
	Failures    []model.ChannelStatusCall
}

type channelStatusCacheKey struct {
	Group     string
	Model     string
	CreatedAt int64
}

type channelStatusSample struct {
	Tally ChannelStatusTally
	Usage ChannelStatusUsage
}

// ChannelStatusUsage holds raw totals, never averages of buckets or models.
type ChannelStatusUsage struct {
	Read              int64
	Input             int64
	FirstTokenSumMs   float64
	FirstTokenSamples int64
}

func (tokens ChannelStatusUsage) plus(other ChannelStatusUsage) ChannelStatusUsage {
	return ChannelStatusUsage{
		Read: tokens.Read + other.Read, Input: tokens.Input + other.Input,
		FirstTokenSumMs:   tokens.FirstTokenSumMs + other.FirstTokenSumMs,
		FirstTokenSamples: tokens.FirstTokenSamples + other.FirstTokenSamples,
	}
}

// ChannelStatusTally counts the outcome of user requests.
type ChannelStatusTally struct {
	Success int64
	Failure int64
	// DurationSum is the summed duration of the successful requests, in seconds.
	DurationSum int64
}

func (tally *ChannelStatusTally) add(other ChannelStatusTally) {
	tally.Success += other.Success
	tally.Failure += other.Failure
	tally.DurationSum += other.DurationSum
}

// ChannelStatusGroupStats is what the logs say about one group.
type ChannelStatusGroupStats struct {
	Total      ChannelStatusTally
	Buckets    [channelStatusBucketCount]ChannelStatusTally
	Models     map[string]*ChannelStatusTally
	Usage      ChannelStatusUsage
	ModelUsage map[string]ChannelStatusUsage
}

// ChannelStatusSnapshot covers the hour ending at UpdatedAt in 12 equal bars.
type ChannelStatusSnapshot struct {
	UpdatedAt   int64
	WindowStart int64
	Groups      map[string]*ChannelStatusGroupStats
}

func (snapshot *ChannelStatusSnapshot) group(name string) *ChannelStatusGroupStats {
	stats := snapshot.Groups[name]
	if stats == nil {
		stats = &ChannelStatusGroupStats{
			Models:     map[string]*ChannelStatusTally{},
			ModelUsage: map[string]ChannelStatusUsage{},
		}
		snapshot.Groups[name] = stats
	}
	return stats
}

func (bucket *channelStatusBucketCache) record(call model.ChannelStatusCall) {
	if call.Failed {
		bucket.Failures = append(bucket.Failures, call)
		return
	}
	key := channelStatusCacheKey{Group: call.GroupName, Model: call.ModelName, CreatedAt: call.CreatedAt}
	sample := bucket.Samples[key]
	sample.Tally.Success++
	sample.Tally.DurationSum += call.UseTime
	sample.Usage.Read += call.Read
	sample.Usage.Input += call.Input
	if call.FirstTokenMs > 0 {
		sample.Usage.FirstTokenSumMs += call.FirstTokenMs
		sample.Usage.FirstTokenSamples++
	}
	bucket.Samples[key] = sample
}

func (snapshot *ChannelStatusSnapshot) record(group, modelName string, createdAt int64, sample channelStatusSample) {
	// The first cached slice can include earlier seconds after a refresh.
	// Each display interval is (start, end], like the full window.
	if createdAt <= snapshot.WindowStart || createdAt > snapshot.UpdatedAt {
		return
	}
	bucket := (createdAt - snapshot.WindowStart - 1) / ChannelStatusBucketSeconds
	stats := snapshot.group(group)
	stats.Total.add(sample.Tally)
	stats.Buckets[bucket].add(sample.Tally)
	modelTally := stats.Models[modelName]
	if modelTally == nil {
		modelTally = &ChannelStatusTally{}
		stats.Models[modelName] = modelTally
	}
	modelTally.add(sample.Tally)
	if sample.Usage.Input > 0 || sample.Usage.FirstTokenSamples > 0 {
		stats.Usage = stats.Usage.plus(sample.Usage)
		stats.ModelUsage[modelName] = stats.ModelUsage[modelName].plus(sample.Usage)
	}
}

// IsChannelStatusFailure reports whether a request that ended with this
// upstream status code counts against the group. Errors caused by the
// request itself, such as 400 or 404, do not; a missing code means the
// upstream could not be reached.
func IsChannelStatusFailure(statusCode int) bool {
	switch {
	case statusCode == 0, statusCode >= 500:
		return true
	case statusCode == 401, statusCode == 403, statusCode == 408, statusCode == 429:
		return true
	}
	return false
}

// BuildChannelStatusSnapshot counts successful calls and final upstream
// failures in (now - 1 hour, now]. Callers hold channelStatusCacheMu.
func BuildChannelStatusSnapshot(monitors []model.ChannelStatusMonitor, now int64) (*ChannelStatusSnapshot, error) {
	snapshot := &ChannelStatusSnapshot{
		UpdatedAt:   now,
		WindowStart: now - ChannelStatusWindowSeconds,
		Groups:      map[string]*ChannelStatusGroupStats{},
	}
	if len(monitors) == 0 {
		return snapshot, nil
	}
	groups := make([]string, 0, len(monitors))
	cacheGroups := make([]string, 0, len(monitors))
	for _, monitor := range monitors {
		groups = append(groups, monitor.Group)
		if monitor.CacheEnabled() {
			cacheGroups = append(cacheGroups, monitor.Group)
		}
	}
	slices.Sort(groups)
	slices.Sort(cacheGroups)
	// Query only the intersections with the requested hour. Fully closed
	// slices are reusable even after the display bars move.
	lastErrors := make(map[string]model.ChannelStatusCall)
	failure := channelStatusSample{Tally: ChannelStatusTally{Failure: 1}}
	first := snapshot.WindowStart - snapshot.WindowStart%ChannelStatusBucketSeconds
	for start := first; start < now; start += ChannelStatusBucketSeconds {
		end := start + ChannelStatusBucketSeconds
		bucket, cached := channelStatusClosedCache[start]
		if !cached || !slices.Equal(bucket.Groups, groups) || !slices.Equal(bucket.CacheGroups, cacheGroups) {
			bucket = channelStatusBucketCache{
				Groups: groups, CacheGroups: cacheGroups, Samples: make(map[channelStatusCacheKey]channelStatusSample),
			}
			if err := model.StreamChannelStatusCalls(groups, cacheGroups, max(start, snapshot.WindowStart), min(end, now), bucket.record); err != nil {
				return nil, err
			}
			if start >= snapshot.WindowStart && end+channelStatusClosedDelaySeconds <= now {
				channelStatusClosedCache[start] = bucket
			}
		}
		for key, sample := range bucket.Samples {
			snapshot.record(key.Group, key.Model, key.CreatedAt, sample)
		}
		for _, row := range bucket.Failures {
			if row.CreatedAt <= snapshot.WindowStart || row.CreatedAt > now {
				continue
			}
			if row.RequestId == "" {
				// Historical rows can lack both a request id and a unique log id.
				if IsChannelStatusFailure(row.StatusCode) {
					snapshot.record(row.GroupName, row.ModelName, row.CreatedAt, failure)
				}
				continue
			}
			last, seen := lastErrors[row.RequestId]
			if !seen || row.CreatedAt > last.CreatedAt || (row.CreatedAt == last.CreatedAt && row.Id > last.Id) {
				lastErrors[row.RequestId] = row
			}
		}
	}
	maps.DeleteFunc(channelStatusClosedCache, func(start int64, _ channelStatusBucketCache) bool {
		return start < first || start >= now
	})

	// A successful retry, including one in an unmonitored group, suppresses
	// earlier failures. A later client error also replaces a service error.
	requestIds := make([]string, 0, len(lastErrors))
	for id, row := range lastErrors {
		if IsChannelStatusFailure(row.StatusCode) {
			requestIds = append(requestIds, id)
		}
	}
	succeeded, err := model.SucceededRequestIds(requestIds, snapshot.WindowStart, now)
	if err != nil {
		return nil, err
	}
	for _, id := range requestIds {
		if !succeeded[id] {
			row := lastErrors[id]
			snapshot.record(row.GroupName, row.ModelName, row.CreatedAt, failure)
		}
	}
	return snapshot, nil
}

// GetChannelStatusSnapshot returns the snapshot of all monitored groups,
// rebuilt at most once a minute.
func GetChannelStatusSnapshot() (*ChannelStatusSnapshot, error) {
	channelStatusCacheMu.Lock()
	defer channelStatusCacheMu.Unlock()
	now := channelStatusNow().Unix()
	if channelStatusCache != nil && now < channelStatusCache.UpdatedAt+int64(channelStatusCacheTTL/time.Second) {
		return channelStatusCache, nil
	}
	monitors, err := model.ListChannelStatusMonitors(true)
	if err != nil {
		return nil, err
	}
	snapshot, err := BuildChannelStatusSnapshot(monitors, now)
	if err != nil {
		return nil, err
	}
	channelStatusCache = snapshot
	return snapshot, nil
}

// InvalidateChannelStatusSnapshot drops the cached snapshot, so a new or
// changed monitor shows its data at once.
func InvalidateChannelStatusSnapshot() {
	channelStatusCacheMu.Lock()
	channelStatusCache = nil
	channelStatusCacheMu.Unlock()
}

// ChannelStatusFigures summarises a tally for the status page.
type ChannelStatusFigures struct {
	Status string `json:"status"`
	// SuccessRate is a percentage; it is null when there were no requests.
	SuccessRate  *float64 `json:"success_rate"`
	SuccessCount int64    `json:"success_count"`
	FailureCount int64    `json:"failure_count"`
	// AverageDurationMs is the mean duration of successful requests.
	AverageDurationMs *float64 `json:"average_duration_ms"`
}

// ChannelStatusMetrics keeps measured and adjusted values separate. A metric
// without valid samples stays null, regardless of its display settings.
type ChannelStatusMetrics struct {
	AverageFirstTokenMs *float64 `json:"average_first_token_ms"`
	DisplayFirstTokenMs *float64 `json:"display_first_token_ms"`
	FirstTokenSamples   int64    `json:"first_token_samples"`
	CacheEnabled        bool     `json:"cache_enabled"`
	CacheReadTokens     int64    `json:"cache_read_tokens"`
	CacheInputTokens    int64    `json:"cache_input_tokens"`
	CacheHitRate        *float64 `json:"cache_hit_rate"`
	CacheDisplayRate    *float64 `json:"cache_display_rate"`
}

// ChannelStatusMetricsOf applies adjustments once after summing all samples
// in a group or model. Never average the adjusted values of individual models.
func ChannelStatusMetricsOf(tokens ChannelStatusUsage, monitor model.ChannelStatusMonitor) ChannelStatusMetrics {
	figures := ChannelStatusMetrics{CacheEnabled: monitor.CacheEnabled()}
	if tokens.FirstTokenSamples > 0 {
		avg := tokens.FirstTokenSumMs / float64(tokens.FirstTokenSamples)
		figures.AverageFirstTokenMs = &avg
		figures.FirstTokenSamples = tokens.FirstTokenSamples
		// A group already faster than the floor keeps its measured time.
		reduced := avg - float64(monitor.FirstTokenCompensationMs)
		figures.DisplayFirstTokenMs = new(min(avg, max(float64(monitor.FirstTokenFloorMs), reduced)))
	}
	if !figures.CacheEnabled || tokens.Input <= 0 {
		return figures
	}
	figures.CacheReadTokens = tokens.Read
	figures.CacheInputTokens = tokens.Input
	rate := float64(tokens.Read) * 100 / float64(tokens.Input)
	figures.CacheHitRate = &rate
	figures.CacheDisplayRate = new(min(monitor.EffectiveCacheDisplayCap(), rate+monitor.CacheCompensation))
	return figures
}

// ChannelStatusFiguresOf marks a success rate of at least 90% as operational,
// 50% to under 90% as degraded, and below 50% as failed.
func ChannelStatusFiguresOf(tally ChannelStatusTally) ChannelStatusFigures {
	figures := ChannelStatusFigures{Status: ChannelStatusUnknown, SuccessCount: tally.Success, FailureCount: tally.Failure}
	total := tally.Success + tally.Failure
	if total == 0 {
		return figures
	}
	rate := float64(tally.Success) * 100 / float64(total)
	figures.SuccessRate = &rate
	switch {
	case rate >= channelStatusOperationalRate:
		figures.Status = ChannelStatusOperational
	case rate >= channelStatusDegradedRate:
		figures.Status = ChannelStatusDegraded
	default:
		figures.Status = ChannelStatusFailed
	}
	if tally.Success > 0 {
		duration := float64(tally.DurationSum) * 1000 / float64(tally.Success)
		figures.AverageDurationMs = &duration
	}
	return figures
}
