package controller

import (
	"cmp"
	"math"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/service/authz"
	"github.com/QuantumNous/new-api/setting/ratio_setting"
	"github.com/gin-gonic/gin"
)

const channelStatusPublicNameMaxRunes = 128

type channelStatusCounts struct {
	Operational int `json:"operational"`
	Degraded    int `json:"degraded"`
	Failed      int `json:"failed"`
	Unknown     int `json:"unknown"`
}

func (counts *channelStatusCounts) add(status string) {
	switch status {
	case service.ChannelStatusOperational:
		counts.Operational++
	case service.ChannelStatusDegraded:
		counts.Degraded++
	case service.ChannelStatusFailed:
		counts.Failed++
	default:
		counts.Unknown++
	}
}

type channelStatusTimelinePoint struct {
	StartAt int64 `json:"start_at"`
	service.ChannelStatusFigures
}

type channelStatusItem struct {
	Id                 int      `json:"id"`
	PublicName         string   `json:"public_name"`
	NameColor          string   `json:"name_color"`
	GroupCategory      string   `json:"group_category"`
	GroupRatio         *float64 `json:"group_ratio,omitempty"`
	OriginalGroupRatio *float64 `json:"original_group_ratio,omitempty"`
	// The group and the adjustment settings are only sent to staff.
	FirstTokenCompensationMs *int64   `json:"first_token_compensation_ms,omitempty"`
	FirstTokenFloorMs        *int64   `json:"first_token_floor_ms,omitempty"`
	Group                    string   `json:"group,omitempty"`
	CacheCompensation        *float64 `json:"cache_compensation,omitempty"`
	CacheDisplayCap          *float64 `json:"cache_display_cap,omitempty"`
	PublicEnabled            bool     `json:"public_enabled"`
	service.ChannelStatusFigures
	service.ChannelStatusMetrics
	Timeline []channelStatusTimelinePoint `json:"timeline"`
	// Older consoles require these fields. Leave their request-based rate
	// unavailable so they never label the new token rate as a request share.
	CacheHitThreshold int      `json:"cache_hit_threshold"`
	CacheHitShare     *float64 `json:"cache_hit_share"`
	CacheHitCount     int64    `json:"cache_hit_count"`
	CacheRequestCount int64    `json:"cache_request_count"`
}

type channelStatusModel struct {
	Model string `json:"model"`
	service.ChannelStatusFigures
	service.ChannelStatusMetrics
}

type channelStatusResponse struct {
	LastUpdatedAt int64               `json:"last_updated_at"`
	WindowStart   int64               `json:"window_start"`
	BucketSeconds int                 `json:"bucket_seconds"`
	Counts        channelStatusCounts `json:"counts"`
	CustomOrder   bool                `json:"custom_order,omitempty"`
	Items         []channelStatusItem `json:"items"`
}

func channelStatusMonitorIdParam(c *gin.Context) (int, bool) {
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil || id <= 0 {
		common.ApiError(c, model.ErrChannelStatusMonitorNotFound)
		return 0, false
	}
	return id, true
}

// channelStatusStaff reports whether the caller may see private monitors and
// the groups behind them.
func channelStatusStaff(c *gin.Context) bool {
	return authz.Can(c.GetInt("id"), c.GetInt("role"), authz.ChannelRead)
}

// Match apiKeyGroupCategory in web/src/lib/group-pricing.ts even when users
// see only a monitor's public alias.
func channelStatusGroupCategory(group string) string {
	name := strings.ToLower(group)
	switch {
	case strings.Contains(name, "claude"):
		return "Claude"
	case strings.Contains(name, "gpt"), strings.Contains(name, "codex"):
		return "GPT"
	case strings.Contains(name, "gemini"):
		return "Gemini"
	default:
		return "Chinese models and others"
	}
}

// Only the viewer's prices are sent to the console. Public aliases never
// expose their internal names, including when a special multiplier applies.
func channelStatusPrices(c *gin.Context, staff bool) (map[string]float64, map[string]float64) {
	if staff {
		return ratio_setting.GetGroupRatioCopy(), nil
	}
	userGroup := c.GetString("user_group")
	return ratio_setting.GetVisibleGroupRatios(userGroup, service.GetUserUsableGroups(userGroup))
}

// Manually placed cards come first. New monitors follow in price order, with
// unpriced groups last and creation order as the tie breaker.
func sortChannelMonitors(monitors []model.ChannelStatusMonitor, ratios map[string]float64) {
	slices.SortStableFunc(monitors, func(a, b model.ChannelStatusMonitor) int {
		if a.SortOrder != b.SortOrder {
			if a.SortOrder == 0 {
				return 1
			}
			if b.SortOrder == 0 {
				return -1
			}
			return cmp.Compare(a.SortOrder, b.SortOrder)
		}
		x, ok := ratios[a.Group]
		if !ok {
			x = math.Inf(1)
		}
		y, ok := ratios[b.Group]
		if !ok {
			y = math.Inf(1)
		}
		return cmp.Compare(x, y)
	})
}

func channelStatusItemOf(monitor model.ChannelStatusMonitor, snapshot *service.ChannelStatusSnapshot, staff bool) channelStatusItem {
	stats := snapshot.Groups[monitor.Group]
	if stats == nil {
		stats = &service.ChannelStatusGroupStats{}
	}
	item := channelStatusItem{
		Id:                   monitor.Id,
		PublicName:           monitor.PublicName,
		NameColor:            monitor.NameColor,
		GroupCategory:        channelStatusGroupCategory(monitor.Group),
		PublicEnabled:        monitor.PublicEnabled,
		ChannelStatusFigures: service.ChannelStatusFiguresOf(stats.Total),
		ChannelStatusMetrics: service.ChannelStatusMetricsOf(stats.Usage, monitor),
		CacheHitThreshold:    monitor.CacheHitThreshold,
		Timeline:             make([]channelStatusTimelinePoint, 0, len(stats.Buckets)),
	}
	if staff {
		item.Group = monitor.Group
		item.FirstTokenCompensationMs = &monitor.FirstTokenCompensationMs
		item.FirstTokenFloorMs = &monitor.FirstTokenFloorMs
		item.CacheCompensation = &monitor.CacheCompensation
		item.CacheDisplayCap = new(monitor.EffectiveCacheDisplayCap())
	}
	for bucket, tally := range stats.Buckets {
		item.Timeline = append(item.Timeline, channelStatusTimelinePoint{
			StartAt:              snapshot.WindowStart + int64(bucket)*service.ChannelStatusBucketSeconds,
			ChannelStatusFigures: service.ChannelStatusFiguresOf(tally),
		})
	}
	return item
}

// GetChannelStatus returns the last hour of every monitor the caller can see.
func GetChannelStatus(c *gin.Context) {
	staff := channelStatusStaff(c)
	monitors, err := model.ListChannelStatusMonitors(staff)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	snapshot, err := service.GetChannelStatusSnapshot()
	if err != nil {
		common.ApiError(c, err)
		return
	}
	ratios, originals := channelStatusPrices(c, staff)
	sortChannelMonitors(monitors, ratios)
	response := channelStatusResponse{
		CustomOrder:   staff && len(monitors) > 0 && monitors[0].SortOrder > 0,
		LastUpdatedAt: snapshot.UpdatedAt,
		WindowStart:   snapshot.WindowStart,
		BucketSeconds: service.ChannelStatusBucketSeconds,
		Items:         make([]channelStatusItem, 0, len(monitors)),
	}
	for _, monitor := range monitors {
		item := channelStatusItemOf(monitor, snapshot, staff)
		item.setPrice(monitor.Group, ratios, originals)
		response.Counts.add(item.Status)
		response.Items = append(response.Items, item)
	}
	common.ApiSuccess(c, response)
}

func (item *channelStatusItem) setPrice(group string, ratios, originals map[string]float64) {
	if ratio, ok := ratios[group]; ok {
		item.GroupRatio = &ratio
	}
	if ratio, ok := originals[group]; ok {
		item.OriginalGroupRatio = &ratio
	}
}

// GetUserGroupStatus matches public monitors to the caller's selectable groups
// by routing name. Aliases need not be unique. Auto routes to other groups.
func GetUserGroupStatus(c *gin.Context) {
	monitors, err := model.ListChannelStatusMonitors(false)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	ratios, _ := channelStatusPrices(c, false)
	monitors = slices.DeleteFunc(monitors, func(m model.ChannelStatusMonitor) bool {
		_, selectable := ratios[m.Group]
		return !selectable || m.Group == "" || m.Group == "auto"
	})

	// Keep the picker payload independent of the full monitor and its raw metrics.
	type groupStatus struct {
		Group               string     `json:"group"`
		Status              string     `json:"status"`
		SuccessRate         *float64   `json:"success_rate"`
		DisplayFirstTokenMs *float64   `json:"display_first_token_ms"`
		CacheEnabled        bool       `json:"cache_enabled"`
		CacheDisplayRate    *float64   `json:"cache_display_rate"`
		Timeline            []*float64 `json:"timeline"`
	}
	items := make([]groupStatus, 0, len(monitors))
	var windowStart int64
	if len(monitors) > 0 {
		snapshot, err := service.GetChannelStatusSnapshot()
		if err != nil {
			common.ApiError(c, err)
			return
		}
		windowStart = snapshot.WindowStart
		for _, monitor := range monitors {
			item := channelStatusItemOf(monitor, snapshot, false)
			rates := make([]*float64, len(item.Timeline))
			for i, point := range item.Timeline {
				rates[i] = point.SuccessRate
			}
			items = append(items, groupStatus{
				Group:               monitor.Group,
				Status:              item.Status,
				SuccessRate:         item.SuccessRate,
				DisplayFirstTokenMs: item.DisplayFirstTokenMs,
				CacheEnabled:        item.CacheEnabled,
				CacheDisplayRate:    item.CacheDisplayRate,
				Timeline:            rates,
			})
		}
	}
	common.ApiSuccess(c, gin.H{
		"window_start":   windowStart,
		"bucket_seconds": service.ChannelStatusBucketSeconds,
		"items":          items,
	})
}

// GetChannelStatusDetail returns one monitor with its models, busiest first.
func GetChannelStatusDetail(c *gin.Context) {
	id, ok := channelStatusMonitorIdParam(c)
	if !ok {
		return
	}
	staff := channelStatusStaff(c)
	monitor, err := model.GetChannelStatusMonitor(id, staff)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	snapshot, err := service.GetChannelStatusSnapshot()
	if err != nil {
		common.ApiError(c, err)
		return
	}
	models := make([]channelStatusModel, 0)
	if stats := snapshot.Groups[monitor.Group]; stats != nil {
		for name, tally := range stats.Models {
			models = append(models, channelStatusModel{
				Model:                name,
				ChannelStatusFigures: service.ChannelStatusFiguresOf(*tally),
				ChannelStatusMetrics: service.ChannelStatusMetricsOf(stats.ModelUsage[name], *monitor),
			})
		}
	}
	slices.SortFunc(models, func(a, b channelStatusModel) int {
		return cmp.Or(
			cmp.Compare(b.SuccessCount+b.FailureCount, a.SuccessCount+a.FailureCount),
			cmp.Compare(a.Model, b.Model),
		)
	})
	ratios, originals := channelStatusPrices(c, staff)
	item := channelStatusItemOf(*monitor, snapshot, staff)
	item.setPrice(monitor.Group, ratios, originals)
	common.ApiSuccess(c, gin.H{
		"last_updated_at": snapshot.UpdatedAt,
		"monitor":         item,
		"models":          models,
	})
}

// GetChannelStatusPublicSummary returns the status of the public monitors for
// pages that need no sign-in, such as the model square.
func GetChannelStatusPublicSummary(c *gin.Context) {
	monitors, err := model.ListChannelStatusMonitors(false)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	snapshot, err := service.GetChannelStatusSnapshot()
	if err != nil {
		common.ApiError(c, err)
		return
	}
	type publicMonitor struct {
		Id          int      `json:"id"`
		PublicName  string   `json:"public_name"`
		NameColor   string   `json:"name_color"`
		Status      string   `json:"status"`
		SuccessRate *float64 `json:"success_rate"`
	}
	counts := channelStatusCounts{}
	sortChannelMonitors(monitors, ratio_setting.GetGroupRatioCopy())
	items := make([]publicMonitor, 0, len(monitors))
	for _, monitor := range monitors {
		item := channelStatusItemOf(monitor, snapshot, false)
		counts.add(item.Status)
		items = append(items, publicMonitor{
			Id:          item.Id,
			PublicName:  item.PublicName,
			NameColor:   item.NameColor,
			Status:      item.Status,
			SuccessRate: item.SuccessRate,
		})
	}
	common.ApiSuccess(c, gin.H{
		"last_updated_at": snapshot.UpdatedAt,
		"counts":          counts,
		"monitors":        items,
	})
}

// channelStatusMonitorFromRequest reads and validates a monitor from the body.
func channelStatusMonitorFromRequest(c *gin.Context, id int) (*model.ChannelStatusMonitor, bool) {
	var request struct {
		Group                    string   `json:"group"`
		PublicName               string   `json:"public_name"`
		NameColor                string   `json:"name_color"`
		PublicEnabled            bool     `json:"public_enabled"`
		CacheEnabled             *bool    `json:"cache_enabled"`
		CacheHitThreshold        int      `json:"cache_hit_threshold"`
		CacheCompensation        *float64 `json:"cache_compensation"`
		CacheDisplayCap          *float64 `json:"cache_display_cap"`
		FirstTokenCompensationMs *int64   `json:"first_token_compensation_ms"`
		FirstTokenFloorMs        *int64   `json:"first_token_floor_ms"`
	}
	if err := common.DecodeJson(c.Request.Body, &request); err != nil {
		common.ApiErrorT(c, "Invalid parameters")
		return nil, false
	}
	monitor := &model.ChannelStatusMonitor{
		Id:                id,
		Group:             strings.TrimSpace(request.Group),
		PublicName:        strings.TrimSpace(request.PublicName),
		NameColor:         strings.ToUpper(strings.TrimSpace(request.NameColor)),
		PublicEnabled:     request.PublicEnabled,
		CacheHitThreshold: request.CacheHitThreshold,
		CacheDisplayCap:   new(100.0),
	}
	if request.CacheEnabled != nil {
		monitor.CacheHitThreshold = 0
		if *request.CacheEnabled {
			monitor.CacheHitThreshold = 1
		}
	} else if monitor.CacheHitThreshold < 0 || monitor.CacheHitThreshold > 100 {
		common.ApiErrorT(c, "Cache hit threshold must be from 1 to 100, or empty")
		return nil, false
	}
	for _, value := range []*float64{request.CacheCompensation, request.CacheDisplayCap} {
		if value == nil {
			continue
		}
		if *value < 0 || *value > 100 {
			common.ApiErrorT(c, "Invalid parameters")
			return nil, false
		}
		if math.Round(*value*100)/100 != *value {
			common.ApiErrorT(c, "Use at most two decimal places")
			return nil, false
		}
	}
	const maxSafeMilliseconds = 1<<53 - 1 // Console fields round-trip through JavaScript numbers.
	for _, ms := range []*int64{request.FirstTokenCompensationMs, request.FirstTokenFloorMs} {
		if ms != nil && (*ms < 0 || *ms > maxSafeMilliseconds) {
			common.ApiErrorT(c, "Invalid parameters")
			return nil, false
		}
	}
	if monitor.Group == "" || !ratio_setting.ContainsGroupRatio(monitor.Group) {
		common.ApiErrorT(c, "This group does not exist")
		return nil, false
	}
	if monitor.PublicName == "" {
		common.ApiErrorT(c, "Display name is required")
		return nil, false
	}
	if utf8.RuneCountInString(monitor.PublicName) > channelStatusPublicNameMaxRunes {
		common.ApiErrorT(c, "Display name must be at most {{max}} characters", map[string]any{"max": channelStatusPublicNameMaxRunes})
		return nil, false
	}
	if monitor.NameColor != "" {
		valid := len(monitor.NameColor) == 7 && monitor.NameColor[0] == '#'
		for _, r := range monitor.NameColor[1:] {
			valid = valid && strings.ContainsRune("0123456789ABCDEF", r)
		}
		if !valid {
			common.ApiErrorT(c, "Name color must use #RRGGBB format")
			return nil, false
		}
	}
	// Older clients omit these fields. Keep existing display settings when
	// editing the monitor, including an explicitly configured zero cap.
	missingCacheSettings := request.CacheCompensation == nil || request.CacheDisplayCap == nil
	missingTimingSettings := request.FirstTokenCompensationMs == nil || request.FirstTokenFloorMs == nil
	if id != 0 && (missingCacheSettings || missingTimingSettings) {
		existing, err := model.GetChannelStatusMonitor(id, true)
		if err != nil {
			common.ApiError(c, err)
			return nil, false
		}
		monitor.CacheCompensation = existing.CacheCompensation
		monitor.CacheDisplayCap = new(existing.EffectiveCacheDisplayCap())
		monitor.FirstTokenCompensationMs = existing.FirstTokenCompensationMs
		monitor.FirstTokenFloorMs = existing.FirstTokenFloorMs
	}
	if request.CacheCompensation != nil {
		monitor.CacheCompensation = *request.CacheCompensation
	}
	if request.CacheDisplayCap != nil {
		monitor.CacheDisplayCap = request.CacheDisplayCap
	}
	if request.FirstTokenCompensationMs != nil {
		monitor.FirstTokenCompensationMs = *request.FirstTokenCompensationMs
	}
	if request.FirstTokenFloorMs != nil {
		monitor.FirstTokenFloorMs = *request.FirstTokenFloorMs
	}
	return monitor, true
}

func CreateChannelStatusMonitor(c *gin.Context) {
	saveChannelStatusMonitor(c, 0)
}

func UpdateChannelStatusMonitor(c *gin.Context) {
	id, ok := channelStatusMonitorIdParam(c)
	if !ok {
		return
	}
	saveChannelStatusMonitor(c, id)
}

func saveChannelStatusMonitor(c *gin.Context, id int) {
	monitor, ok := channelStatusMonitorFromRequest(c, id)
	if !ok {
		return
	}
	if id == 0 {
		monitor.CreatedBy = c.GetInt("id")
	}
	if err := model.SaveChannelStatusMonitor(monitor); err != nil {
		common.ApiError(c, err)
		return
	}
	service.InvalidateChannelStatusSnapshot()
	common.ApiSuccess(c, struct {
		*model.ChannelStatusMonitor
		CacheEnabled bool `json:"cache_enabled"`
	}{monitor, monitor.CacheEnabled()})
}

func UpdateChannelStatusOrder(c *gin.Context) {
	var request struct {
		Ids []int `json:"ids"`
	}
	if err := common.DecodeJson(c.Request.Body, &request); err != nil || request.Ids == nil {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	if err := model.SetChannelStatusOrder(request.Ids); err != nil {
		common.ApiError(c, err)
		return
	}
	// Lists read order directly. No need to rebuild the shared log snapshot.
	common.ApiSuccess(c, nil)
}

func DeleteChannelStatusMonitor(c *gin.Context) {
	id, ok := channelStatusMonitorIdParam(c)
	if !ok {
		return
	}
	if err := model.DeleteChannelStatusMonitor(id); err != nil {
		common.ApiError(c, err)
		return
	}
	service.InvalidateChannelStatusSnapshot()
	common.ApiSuccess(c, nil)
}
