package service

import (
	"context"
	"time"

	"github.com/QuantumNous/new-api/model"
)

// The system task lease serializes refreshes across masters. Rebuild the
// current and previous two buckets to catch late writes; after downtime also
// cover the gap up to the start of the report. A read never scans the logs.
func RefreshChannelCostRollup(ctx context.Context, ranges UpstreamCostRanges, lastStart int64) error {
	const hour = model.ChannelCostBucketSeconds
	current := ranges.Now - ranges.Now%hour
	first := ranges.WeekStart
	if lastStart > 0 {
		first = max(first, min(current-2*hour, lastStart-lastStart%hour-hour))
	}
	for start := first; start <= current; start += hour {
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := model.RebuildChannelCostHourContext(ctx, start); err != nil {
			return err
		}
	}
	return model.DeleteChannelCostHoursBefore(ranges.Now - int64(31*24*time.Hour/time.Second))
}
