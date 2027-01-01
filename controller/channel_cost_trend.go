package controller

import (
	"time"

	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
)

// A missing bill checkpoint is unknown, never zero. Cost and cumulative cost
// may be known independently when collection starts in the middle of a day.
type costTrendPoint struct {
	Start          int64    `json:"start"`
	Used           int64    `json:"used"`
	Cost           *float64 `json:"cost"`
	CumulativeCost *float64 `json:"cumulative_cost"`
	Estimated      bool     `json:"estimated"`
}
type costComparison struct {
	Used      int64   `json:"used"`
	Cost      float64 `json:"cost"`
	Estimated bool    `json:"estimated"`
}

func estimatedChannelCost(used int64, base float64, ratio *float64) float64 {
	if ratio == nil {
		return float64(used)
	}
	return base * *ratio
}

// A successfully billed channel is included once even when it has multiple
// groups. No totals are ever applied to customer billing or wallet balances.
func costCheckpoint(data costDashboard, now int64) model.ChannelCostSnapshot {
	row := model.ChannelCostSnapshot{StartedAt: now}
	billed := make(map[int]channelUpstreamCostItem, len(data.Upstream.Channels))
	for _, ch := range data.Upstream.Channels {
		if ch.Error == nil {
			billed[ch.ChannelId] = ch
		}
	}
	counted := make(map[int]bool)
	for _, g := range data.Groups {
		for _, ch := range g.Channels {
			row.TodayUsed += ch.Today.Quota
			row.YesterdayUsed += ch.Yesterday.Quota
			row.WeekUsed += ch.Week.Quota
			if bill, ok := billed[ch.Id]; ok {
				if !counted[ch.Id] {
					row.TodayCost += bill.Today.Quota
					row.YesterdayCost += bill.Yesterday.Quota
					row.WeekCost += bill.Week.Quota
					counted[ch.Id] = true
				}
				continue
			}
			if ch.Week.Quota != 0 || ch.Week.BaseQuota != 0 || ch.Today.Quota != 0 || ch.Yesterday.Quota != 0 {
				row.Estimated = true
			}
			row.TodayCost += estimatedChannelCost(ch.Today.Quota, ch.Today.BaseQuota, ch.Ratio)
			row.YesterdayCost += estimatedChannelCost(ch.Yesterday.Quota, ch.Yesterday.BaseQuota, ch.Ratio)
			row.WeekCost += estimatedChannelCost(ch.Week.Quota, ch.Week.BaseQuota, ch.Ratio)
		}
	}
	return row
}

// Historic upstreams expose window totals, not hour-by-hour data. Use
// differences between nearby samples, and leave gaps across outages.
func costTrends(r service.UpstreamCostRanges, catalog costCatalog, buckets []model.ChannelCostHourly, history []model.ChannelCostSnapshot, current model.ChannelCostSnapshot) (map[string][]costTrendPoint, map[string]costComparison) {
	const hour = model.ChannelCostBucketSeconds
	const day = costDaySeconds
	const tolerance = int64((costCollectionInterval + 2*time.Minute) / time.Second)
	channels := make(map[int]*float64, len(catalog.channels))
	for _, ch := range catalog.channels {
		channels[ch.Id] = nil
		if ratio, ok := catalog.ratios[ch.Id]; ok {
			channels[ch.Id] = &ratio
		}
	}
	hourly := make(map[int64]costComparison)
	daily := make(map[int64]costComparison)
	for _, b := range buckets {
		ratio, ok := channels[b.ChannelId]
		if !ok {
			continue
		}
		cost := estimatedChannelCost(b.Quota, b.BaseQuota, ratio)
		h := hourly[b.BucketStart]
		h.Used += b.Quota
		h.Cost += cost
		hourly[b.BucketStart] = h
		dayStart := costRangesAt(b.BucketStart).TodayStart
		d := daily[dayStart]
		d.Used += b.Quota
		d.Cost += cost
		daily[dayStart] = d
	}
	hasBills := len(catalog.billings) > 0
	for _, a := range catalog.accounts {
		if len(a.ChannelIds) > 0 {
			hasBills = true
			break
		}
	}
	// The latest report on the following day supplies a complete yesterday,
	// even if no job ran exactly at midnight.
	byDay := make(map[int64]model.ChannelCostSnapshot)
	for _, sample := range history {
		byDay[costRangesAt(sample.StartedAt).TodayStart] = sample
	}
	byDay[r.TodayStart] = current
	near := func(target, window int64) *model.ChannelCostSnapshot {
		var found *model.ChannelCostSnapshot
		distance := tolerance + 1
		for i := range history {
			sample := &history[i]
			delta := sample.StartedAt - target
			if delta < 0 {
				delta = -delta
			}
			if delta < distance && sample.StartedAt >= window && sample.StartedAt < window+day {
				found = sample
				distance = delta
			}
		}
		return found
	}
	comparisons := map[string]costComparison{}
	if prior := near(r.Now-day, r.YesterdayStart); prior != nil {
		comparisons["today"] = costComparison{Used: prior.TodayUsed, Cost: prior.TodayCost, Estimated: prior.Estimated}
	}
	if prior, ok := byDay[r.YesterdayStart]; ok {
		comparisons["yesterday"] = costComparison{Used: prior.YesterdayUsed, Cost: prior.YesterdayCost, Estimated: prior.Estimated}
	}
	if prior := near(r.Now-7*day, r.TodayStart-7*day); prior != nil {
		comparisons["week"] = costComparison{Used: prior.WeekUsed, Cost: prior.WeekCost, Estimated: prior.Estimated}
	}
	series := map[string][]costTrendPoint{}
	for _, win := range []struct {
		label      string
		start, end int64
		final      float64
	}{
		{"today", r.TodayStart, r.Now, current.TodayCost},
		{"yesterday", r.YesterdayStart, r.TodayStart, current.YesterdayCost},
	} {
		previous := new(float64)
		prevEstimated := false
		for t := win.start; t < win.end || t == win.start; t += hour {
			usage := hourly[t]
			point := costTrendPoint{Start: t, Used: usage.Used}
			var end *float64
			estimated := false
			switch {
			case t+hour >= win.end:
				end = new(win.final)
				estimated = current.Estimated
			case !hasBills:
				end = new(*previous + usage.Cost)
				estimated = true
			default:
				if sample := near(t+hour, win.start); sample != nil {
					end = new(sample.TodayCost)
					estimated = sample.Estimated
				}
			}
			point.CumulativeCost = end
			point.Estimated = estimated || prevEstimated
			if previous != nil && end != nil {
				point.Cost = new(*end - *previous)
			}
			series[win.label] = append(series[win.label], point)
			previous = end
			prevEstimated = estimated
		}
	}
	// Anchor the cumulative series at the exact seven-day bill total. A gap
	// before the first saved day must not invalidate known recent cumulative totals.
	week := make([]costTrendPoint, 7)
	remaining := new(current.WeekCost)
	for i := 6; i >= 0; i-- {
		t := r.WeekStart + int64(i)*day
		d := daily[t]
		point := costTrendPoint{Start: t, Used: d.Used, CumulativeCost: remaining}
		switch {
		case !hasBills:
			point.Cost = new(d.Cost)
			point.Estimated = true
		case t == r.TodayStart:
			point.Cost = new(current.TodayCost)
			point.Estimated = current.Estimated
		default:
			if next, ok := byDay[t+day]; ok {
				point.Cost = new(next.YesterdayCost)
				point.Estimated = next.Estimated
			}
		}
		week[i] = point
		if point.Cost != nil && remaining != nil {
			remaining = new(*remaining - *point.Cost)
		} else {
			remaining = nil
		}
	}
	series["week"] = week
	return series, comparisons
}
