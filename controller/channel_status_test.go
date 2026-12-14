package controller

import (
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting/ratio_setting"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type channelStatusTestResponse struct {
	LastUpdatedAt int64               `json:"last_updated_at"`
	WindowStart   int64               `json:"window_start"`
	BucketSeconds int64               `json:"bucket_seconds"`
	Counts        channelStatusCounts `json:"counts"`
	Items         []channelStatusItem `json:"items"`
}

func setupChannelStatusTest(t *testing.T) {
	t.Helper()
	db := setupModelListControllerTestDB(t)
	require.NoError(t, db.AutoMigrate(&model.ChannelStatusMonitor{}, &model.Log{}))
	previous := ratio_setting.GroupRatio2JSONString()
	t.Cleanup(func() { require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(previous)) })
	require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(`{"default":1,"vip":2,"spare":1}`))
	service.InvalidateChannelStatusSnapshot()
	t.Cleanup(service.InvalidateChannelStatusSnapshot)
}

func callChannelStatus(t *testing.T, handler gin.HandlerFunc, method string, role int, params gin.Params, body string) ticketResponse {
	t.Helper()
	recorder := httptest.NewRecorder()
	ctx, _ := gin.CreateTestContext(recorder)
	ctx.Request = httptest.NewRequest(method, "/", strings.NewReader(body))
	ctx.Request.Header.Set("Content-Type", "application/json")
	ctx.Params = params
	ctx.Set("id", 1)
	ctx.Set("role", role)
	handler(ctx)
	var response ticketResponse
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
	return response
}

func addChannelStatusLog(t *testing.T, group, modelName string, logType int, createdAt int64, requestId string, statusCode int) {
	t.Helper()
	other := ""
	if logType == model.LogTypeError {
		other = `{"status_code":` + strconv.Itoa(statusCode) + `}`
	}
	require.NoError(t, model.LOG_DB.Create(&model.Log{
		Type: logType, Group: group, ModelName: modelName, CreatedAt: createdAt,
		RequestId: requestId, UseTime: 2, Other: other,
	}).Error)
}

func TestChannelStatusCountsEachRequestOnceFromTheGroupLogs(t *testing.T) {
	setupChannelStatusTest(t)
	now := time.Now().Unix()
	for i := range 19 {
		addChannelStatusLog(t, "vip", "gpt-5", model.LogTypeConsume, now-60, "ok-"+strconv.Itoa(i), 0)
	}
	// A retried request that finally succeeded is one success.
	addChannelStatusLog(t, "vip", "gpt-5", model.LogTypeError, now-30, "retried", 503)
	addChannelStatusLog(t, "vip", "gpt-5", model.LogTypeConsume, now-29, "retried", 0)
	// The user received a rate limit: a failure.
	addChannelStatusLog(t, "vip", "claude", model.LogTypeError, now-10, "limited", 429)
	// Requests the user got wrong are left out, judged by the last error.
	addChannelStatusLog(t, "vip", "gpt-5", model.LogTypeError, now-20, "bad-input", 400)
	addChannelStatusLog(t, "vip", "gpt-5", model.LogTypeError, now-21, "bad-after-retry", 503)
	addChannelStatusLog(t, "vip", "gpt-5", model.LogTypeError, now-20, "bad-after-retry", 404)
	// Logs older than an hour and logs of unmonitored groups do not count.
	addChannelStatusLog(t, "vip", "gpt-5", model.LogTypeError, now-4000, "old", 503)
	addChannelStatusLog(t, "spare", "gpt-5", model.LogTypeError, now-10, "spare", 503)
	addChannelStatusLog(t, "default", "gpt-5", model.LogTypeConsume, now-10, "d-ok", 0)
	addChannelStatusLog(t, "default", "gpt-5", model.LogTypeError, now-10, "d-fail", 502)

	require.NoError(t, model.SaveChannelStatusMonitor(&model.ChannelStatusMonitor{Group: "vip", PublicName: "VIP", PublicEnabled: true}))
	require.NoError(t, model.SaveChannelStatusMonitor(&model.ChannelStatusMonitor{Group: "default", PublicName: "Internal"}))

	staffResponse := callChannelStatus(t, GetChannelStatus, http.MethodGet, common.RoleRootUser, nil, "")
	require.True(t, staffResponse.Success, staffResponse.Message)
	var staff channelStatusTestResponse
	require.NoError(t, common.Unmarshal(staffResponse.Data, &staff))
	require.Len(t, staff.Items, 2)
	vip, internal := staff.Items[0], staff.Items[1]
	assert.Equal(t, "vip", vip.Group)
	assert.Equal(t, int64(20), vip.SuccessCount)
	assert.Equal(t, int64(1), vip.FailureCount)
	require.NotNil(t, vip.SuccessRate)
	assert.InDelta(t, 100.0*20/21, *vip.SuccessRate, 0.001)
	assert.Equal(t, service.ChannelStatusOperational, vip.Status)
	require.NotNil(t, vip.AverageDurationMs)
	assert.InDelta(t, 2000, *vip.AverageDurationMs, 0.001)
	assert.Equal(t, service.ChannelStatusDegraded, internal.Status, "1 of 2 requests failed")
	assert.Equal(t, channelStatusCounts{Operational: 1, Degraded: 1}, staff.Counts)

	require.Len(t, vip.Timeline, 12)
	failureBucket := (now - 10 - staff.WindowStart) / staff.BucketSeconds
	assert.Equal(t, service.ChannelStatusDegraded, internal.Timeline[failureBucket].Status)
	assert.Equal(t, int64(1), vip.Timeline[failureBucket].FailureCount)
	assert.Equal(t, staff.WindowStart+failureBucket*staff.BucketSeconds, vip.Timeline[failureBucket].StartAt)

	userResponse := callChannelStatus(t, GetChannelStatus, http.MethodGet, common.RoleCommonUser, nil, "")
	var user channelStatusTestResponse
	require.NoError(t, common.Unmarshal(userResponse.Data, &user))
	require.Len(t, user.Items, 1, "users only see public monitors")
	assert.Equal(t, "VIP", user.Items[0].PublicName)
	assert.Empty(t, user.Items[0].Group, "users are not told the group")

	detail := callChannelStatus(t, GetChannelStatusDetail, http.MethodGet, common.RoleCommonUser, gin.Params{{Key: "id", Value: strconv.Itoa(vip.Id)}}, "")
	require.True(t, detail.Success, detail.Message)
	var detailData struct {
		Models []channelStatusModel `json:"models"`
	}
	require.NoError(t, common.Unmarshal(detail.Data, &detailData))
	require.Len(t, detailData.Models, 2)
	assert.Equal(t, "gpt-5", detailData.Models[0].Model, "busiest model first")
	assert.Equal(t, service.ChannelStatusFailed, detailData.Models[1].Status)
	hidden := callChannelStatus(t, GetChannelStatusDetail, http.MethodGet, common.RoleCommonUser, gin.Params{{Key: "id", Value: strconv.Itoa(internal.Id)}}, "")
	assert.Equal(t, model.ErrChannelStatusMonitorNotFound.Key, hidden.MessageKey)

	public := callChannelStatus(t, GetChannelStatusPublicSummary, http.MethodGet, 0, nil, "")
	assert.Contains(t, string(public.Data), `"public_name":"VIP"`)
	assert.NotContains(t, string(public.Data), "Internal")
	assert.NotContains(t, string(public.Data), `"group_category"`)
}

func TestChannelStatusShowsGroupCategoryWithoutExposingAliasedGroups(t *testing.T) {
	setupChannelStatusTest(t)
	groups := []struct{ name, category string }{
		{"private-CoDeX", "GPT"},
		{"internal-gPt-gemini", "GPT"},
		{"internal-Claude-GPT", "Claude"},
		{"internal-GEMINI", "Gemini"},
		{"internal-deepseek", "Chinese models and others"},
	}
	for i, group := range groups {
		require.NoError(t, model.SaveChannelStatusMonitor(&model.ChannelStatusMonitor{
			Group: group.name, PublicName: "Route " + strconv.Itoa(i), PublicEnabled: true,
		}))
	}

	type item struct {
		Id       int    `json:"id"`
		Category string `json:"group_category"`
	}
	list := callChannelStatus(t, GetChannelStatus, http.MethodGet, common.RoleCommonUser, nil, "")
	require.True(t, list.Success, list.Message)
	var data struct {
		Items []item `json:"items"`
	}
	require.NoError(t, common.Unmarshal(list.Data, &data))
	require.Len(t, data.Items, len(groups))
	for i, group := range groups {
		assert.Equal(t, group.category, data.Items[i].Category, group.name)
		assert.NotContains(t, string(list.Data), group.name)
	}
	detail := callChannelStatus(t, GetChannelStatusDetail, http.MethodGet, common.RoleCommonUser,
		gin.Params{{Key: "id", Value: strconv.Itoa(data.Items[0].Id)}}, "")
	require.True(t, detail.Success, detail.Message)
	var detailData struct {
		Monitor item `json:"monitor"`
	}
	require.NoError(t, common.Unmarshal(detail.Data, &detailData))
	assert.Equal(t, "GPT", detailData.Monitor.Category)
	assert.NotContains(t, string(detail.Data), groups[0].name)
}

func TestChannelStatusRatesTheShareOfSuccessfulRequests(t *testing.T) {
	tests := []struct {
		success, failure int64
		status           string
	}{
		{0, 0, service.ChannelStatusUnknown},
		{9244, 756, service.ChannelStatusOperational},
		{90, 10, service.ChannelStatusOperational},
		{8999, 1001, service.ChannelStatusDegraded},
		{50, 50, service.ChannelStatusDegraded},
		{4999, 5001, service.ChannelStatusFailed},
	}
	for _, tt := range tests {
		figures := service.ChannelStatusFiguresOf(service.ChannelStatusTally{Success: tt.success, Failure: tt.failure})
		assert.Equal(t, tt.status, figures.Status, "%d/%d", tt.success, tt.failure)
	}
}

func TestChannelStatusMonitorsAreValidatedPerGroup(t *testing.T) {
	setupChannelStatusTest(t)
	create := func(body string) ticketResponse {
		return callChannelStatus(t, CreateChannelStatusMonitor, http.MethodPost, common.RoleRootUser, nil, body)
	}

	assert.Equal(t, "This group does not exist", create(`{"group":"ghost","public_name":"Ghost"}`).MessageKey)
	assert.Equal(t, "Display name is required", create(`{"group":"vip","public_name":"  "}`).MessageKey)
	assert.Equal(t, "Name color must use #RRGGBB format", create(`{"group":"vip","public_name":"VIP","name_color":"red"}`).MessageKey)
	for _, threshold := range []string{"-1", "101"} {
		assert.Equal(t, "Cache hit threshold must be from 1 to 100, or empty", create(`{"group":"vip","public_name":"VIP","cache_hit_threshold":`+threshold+`}`).MessageKey)
	}
	for _, field := range []string{"cache_compensation", "cache_display_cap"} {
		for _, invalid := range []string{"-0.01", "100.01", "1.234"} {
			response := create(`{"group":"vip","public_name":"VIP","` + field + `":` + invalid + `}`)
			require.False(t, response.Success, "%s=%s", field, invalid)
		}
	}

	created := create(`{"group":"vip","public_name":"VIP","name_color":"#12ab3c","public_enabled":true,"cache_hit_threshold":80}`)
	require.True(t, created.Success, created.Message)
	var monitor model.ChannelStatusMonitor
	require.NoError(t, common.Unmarshal(created.Data, &monitor))
	assert.Equal(t, "#12AB3C", monitor.NameColor)
	assert.Equal(t, 80, monitor.CacheHitThreshold)
	assert.Equal(t, model.ErrChannelStatusGroupTaken.Key, create(`{"group":"vip","public_name":"Again"}`).MessageKey)

	idParams := gin.Params{{Key: "id", Value: strconv.Itoa(monitor.Id)}}
	updated := callChannelStatus(t, UpdateChannelStatusMonitor, http.MethodPut, common.RoleRootUser, idParams, `{"group":"default","public_name":"Standard","public_enabled":false}`)
	require.True(t, updated.Success, updated.Message)
	stored, err := model.GetChannelStatusMonitor(monitor.Id, true)
	require.NoError(t, err)
	assert.Equal(t, "default", stored.Group)
	assert.False(t, stored.PublicEnabled)
	assert.Zero(t, stored.CacheHitThreshold)

	deleted := callChannelStatus(t, DeleteChannelStatusMonitor, http.MethodDelete, common.RoleRootUser, idParams, "")
	require.True(t, deleted.Success, deleted.Message)
	again := callChannelStatus(t, DeleteChannelStatusMonitor, http.MethodDelete, common.RoleRootUser, idParams, "")
	assert.Equal(t, model.ErrChannelStatusMonitorNotFound.Key, again.MessageKey)
}

func addChannelStatusCacheLog(t *testing.T, group string, createdAt int64, promptTokens int, other string) {
	t.Helper()
	require.NoError(t, model.LOG_DB.Create(&model.Log{
		Type: model.LogTypeConsume, Group: group, ModelName: "claude", CreatedAt: createdAt,
		PromptTokens: promptTokens, UseTime: 1, Other: other,
	}).Error)
}

func TestChannelStatusUsesInputTokensAcrossAllSuccessfulRequests(t *testing.T) {
	setupChannelStatusTest(t)
	now := time.Now().Unix()
	addChannelStatusCacheLog(t, "vip", now-60, 1000, `{"cache_tokens":800}`)
	addChannelStatusCacheLog(t, "vip", now-60, 100, `{"cache_tokens":0}`)
	// Claude usage counts cache reads and writes as input: 300 of 1000 is 30%.
	addChannelStatusCacheLog(t, "vip", now-60, 200, `{"cache_tokens":300,"cache_creation_tokens":500,"claude":true}`)
	// Split writes take precedence over the creation total, while the normalized
	// write field (including zero) overrides both forms.
	addChannelStatusCacheLog(t, "vip", now-60, 100, `{"usage_semantic":"anthropic","cache_tokens":50,"cache_creation_tokens":500,"cache_creation_tokens_5m":80,"cache_creation_tokens_1h":20}`)
	addChannelStatusCacheLog(t, "vip", now-60, 50, `{"claude":true,"cache_tokens":50,"cache_write_tokens":0,"cache_creation_tokens_5m":100}`)
	// Claude reports no prompt tokens when all input came from the cache: 100%.
	addChannelStatusCacheLog(t, "vip", now-60, 0, `{"cache_tokens":1000,"claude":true}`)
	// A request without input tokens, such as an image, is not counted.
	addChannelStatusCacheLog(t, "vip", now-60, 0, "")
	// A bucket that ended long ago is also included.
	addChannelStatusCacheLog(t, "vip", now-1800, 250, `{"cache_tokens":100}`)
	addChannelStatusCacheLog(t, "default", now-60, 1000, `{"cache_tokens":900}`)

	vip := &model.ChannelStatusMonitor{Group: "vip", PublicName: "VIP", PublicEnabled: true, CacheHitThreshold: 50}
	require.NoError(t, model.SaveChannelStatusMonitor(vip))
	require.NoError(t, model.SaveChannelStatusMonitor(&model.ChannelStatusMonitor{Group: "default", PublicName: "Standard", PublicEnabled: true}))
	items := func() []channelStatusItem {
		response := callChannelStatus(t, GetChannelStatus, http.MethodGet, common.RoleCommonUser, nil, "")
		require.True(t, response.Success, response.Message)
		var status channelStatusTestResponse
		require.NoError(t, common.Unmarshal(response.Data, &status))
		require.Len(t, status.Items, 2)
		return status.Items
	}

	listed := items()
	assert.True(t, listed[0].CacheEnabled)
	assert.Equal(t, int64(2300), listed[0].CacheReadTokens)
	assert.Equal(t, int64(3700), listed[0].CacheInputTokens)
	require.NotNil(t, listed[0].CacheHitRate)
	assert.InDelta(t, 2300.0*100/3700, *listed[0].CacheHitRate, 0.000001)
	require.NotNil(t, listed[0].CacheDisplayRate)
	assert.Equal(t, *listed[0].CacheHitRate, *listed[0].CacheDisplayRate)
	assert.False(t, listed[1].CacheEnabled)
	assert.Nil(t, listed[1].CacheHitRate)
	assert.Nil(t, listed[1].CacheDisplayRate)
	assert.Zero(t, listed[1].CacheInputTokens)
	assert.Zero(t, listed[1].CacheReadTokens)

	// An older console can change a positive threshold without changing the rate.
	updated := callChannelStatus(t, UpdateChannelStatusMonitor, http.MethodPut, common.RoleRootUser,
		gin.Params{{Key: "id", Value: strconv.Itoa(vip.Id)}}, `{"group":"vip","public_name":"VIP","public_enabled":true,"cache_hit_threshold":30}`)
	require.True(t, updated.Success, updated.Message)
	assert.Equal(t, listed[0].ChannelStatusCacheFigures, items()[0].ChannelStatusCacheFigures)
	updated = callChannelStatus(t, UpdateChannelStatusMonitor, http.MethodPut, common.RoleRootUser,
		gin.Params{{Key: "id", Value: strconv.Itoa(vip.Id)}}, `{"group":"vip","public_name":"VIP","public_enabled":true,"cache_enabled":false,"cache_hit_threshold":30}`)
	require.True(t, updated.Success, updated.Message)
	assert.Equal(t, service.ChannelStatusCacheFigures{}, items()[0].ChannelStatusCacheFigures)
}

func TestChannelStatusBoundsCacheReadsPerRequest(t *testing.T) {
	setupChannelStatusTest(t)
	const now = int64(1_700_100_000)
	monitor := model.ChannelStatusMonitor{Group: "spare", CacheHitThreshold: 1}
	addChannelStatusCacheLog(t, "spare", now-20, 100, `{"cache_tokens":200}`)
	addChannelStatusCacheLog(t, "spare", now-20, 100, `{"cache_tokens":-5}`)
	addChannelStatusCacheLog(t, "spare", now-20, 100, "malformed")
	addChannelStatusCacheLog(t, "spare", now-20, 0, `{"cache_tokens":10}`)
	require.NoError(t, model.LOG_DB.Create(&model.Log{
		Type: model.LogTypeConsume, Group: "spare", ModelName: "uncached", CreatedAt: now - 20, PromptTokens: 100,
	}).Error)
	snapshot, err := service.BuildChannelStatusSnapshot([]model.ChannelStatusMonitor{monitor}, now)
	require.NoError(t, err)
	group := snapshot.Groups[monitor.Group]
	require.NotNil(t, group)
	figures := service.ChannelStatusCacheFiguresOf(group.Cache, monitor)
	assert.Equal(t, int64(100), figures.CacheReadTokens)
	assert.Equal(t, int64(400), figures.CacheInputTokens)
	require.NotNil(t, figures.CacheHitRate)
	assert.Equal(t, 25.0, *figures.CacheHitRate)
	uncached := service.ChannelStatusCacheFiguresOf(group.ModelCache["uncached"], monitor)
	require.NotNil(t, uncached.CacheHitRate)
	assert.Zero(t, *uncached.CacheHitRate)
}

func TestChannelStatusModelTokenRatesAndDisplayAdjustments(t *testing.T) {
	setupChannelStatusTest(t)
	now := time.Now().Unix()
	require.NoError(t, model.LOG_DB.Create(&[]model.Log{
		{Type: model.LogTypeConsume, Group: "spare", ModelName: "gpt", CreatedAt: now - 1800, PromptTokens: 1000, CompletionTokens: 200, Other: `{"cache_tokens":800}`},
		{Type: model.LogTypeConsume, Group: "spare", ModelName: "gpt", CreatedAt: now - 60, PromptTokens: 100},
		{Type: model.LogTypeConsume, Group: "spare", ModelName: "claude", CreatedAt: now - 60, Other: `{"claude":true,"cache_tokens":400}`},
		{Type: model.LogTypeConsume, Group: "spare", ModelName: "image", CreatedAt: now - 60},
	}).Error)
	created := callChannelStatus(t, CreateChannelStatusMonitor, http.MethodPost, common.RoleRootUser, nil,
		`{"group":"spare","public_name":"Mixed","public_enabled":true,"cache_enabled":true,"cache_compensation":7.25,"cache_display_cap":90.01}`)
	require.True(t, created.Success, created.Message)
	assert.Contains(t, string(created.Data), `"cache_enabled":true`)
	var monitor model.ChannelStatusMonitor
	require.NoError(t, common.Unmarshal(created.Data, &monitor))
	params := gin.Params{{Key: "id", Value: strconv.Itoa(monitor.Id)}}
	staff := callChannelStatus(t, GetChannelStatus, http.MethodGet, common.RoleRootUser, nil, "")
	require.True(t, staff.Success, staff.Message)
	var status channelStatusTestResponse
	require.NoError(t, common.Unmarshal(staff.Data, &status))
	require.Len(t, status.Items, 1)
	item := status.Items[0]
	require.NotNil(t, item.CacheCompensation)
	require.NotNil(t, item.CacheDisplayCap)
	assert.Equal(t, 7.25, *item.CacheCompensation)
	assert.Equal(t, 90.01, *item.CacheDisplayCap)
	assert.NotContains(t, string(staff.Data), "cache_hit_histogram")
	assert.True(t, item.CacheEnabled)
	assert.Equal(t, int64(1200), item.CacheReadTokens)
	assert.Equal(t, int64(1500), item.CacheInputTokens)
	detail := callChannelStatus(t, GetChannelStatusDetail, http.MethodGet, common.RoleCommonUser, params, "")
	require.True(t, detail.Success, detail.Message)
	for _, field := range []string{"cache_hit_histogram", "cache_compensation", "cache_display_cap"} {
		assert.NotContains(t, string(detail.Data), field)
	}
	var data struct {
		Monitor channelStatusItem    `json:"monitor"`
		Models  []channelStatusModel `json:"models"`
	}
	require.NoError(t, common.Unmarshal(detail.Data, &data))
	assert.Equal(t, item.ChannelStatusCacheFigures, data.Monitor.ChannelStatusCacheFigures)
	require.NotNil(t, data.Monitor.CacheHitRate)
	require.NotNil(t, data.Monitor.CacheDisplayRate)
	assert.Equal(t, 80.0, *data.Monitor.CacheHitRate)
	assert.Equal(t, 87.25, *data.Monitor.CacheDisplayRate)
	require.Len(t, data.Models, 3)
	gpt, claude, image := data.Models[0], data.Models[1], data.Models[2]
	assert.Equal(t, "gpt", gpt.Model)
	assert.Equal(t, int64(800), gpt.CacheReadTokens)
	assert.Equal(t, int64(1100), gpt.CacheInputTokens)
	require.NotNil(t, gpt.CacheHitRate)
	require.NotNil(t, gpt.CacheDisplayRate)
	assert.InDelta(t, 800.0*100/1100, *gpt.CacheHitRate, 0.000001)
	assert.InDelta(t, 800.0*100/1100+7.25, *gpt.CacheDisplayRate, 0.000001)
	require.NotNil(t, claude.CacheHitRate)
	require.NotNil(t, claude.CacheDisplayRate)
	assert.Equal(t, 100.0, *claude.CacheHitRate)
	assert.Equal(t, 90.01, *claude.CacheDisplayRate)
	assert.Nil(t, image.CacheHitRate)
	assert.Nil(t, image.CacheDisplayRate)
	public := callChannelStatus(t, GetChannelStatusPublicSummary, http.MethodGet, 0, nil, "")
	require.True(t, public.Success, public.Message)
	assert.NotContains(t, string(public.Data), "cache_")

	// An older client can save the monitor without resetting display settings.
	updated := callChannelStatus(t, UpdateChannelStatusMonitor, http.MethodPut, common.RoleRootUser, params,
		`{"group":"spare","public_name":"Mixed","public_enabled":true,"cache_hit_threshold":79}`)
	require.True(t, updated.Success, updated.Message)
	stored, err := model.GetChannelStatusMonitor(monitor.Id, true)
	require.NoError(t, err)
	assert.Equal(t, 7.25, stored.CacheCompensation)
	require.NotNil(t, stored.CacheDisplayCap)
	assert.Equal(t, 90.01, *stored.CacheDisplayCap)
	updated = callChannelStatus(t, UpdateChannelStatusMonitor, http.MethodPut, common.RoleRootUser, params,
		`{"group":"spare","public_name":"Mixed","public_enabled":true,"cache_enabled":true,"cache_compensation":0,"cache_display_cap":0}`)
	require.True(t, updated.Success, updated.Message)
	detail = callChannelStatus(t, GetChannelStatusDetail, http.MethodGet, common.RoleRootUser, params, "")
	require.True(t, detail.Success, detail.Message)
	require.NoError(t, common.Unmarshal(detail.Data, &data))
	require.Len(t, data.Models, 3)
	assert.Equal(t, int64(800), data.Models[0].CacheReadTokens)
	require.NotNil(t, data.Monitor.CacheDisplayRate)
	assert.Zero(t, *data.Monitor.CacheDisplayRate)
	require.NotNil(t, data.Monitor.CacheCompensation)
	assert.Zero(t, *data.Monitor.CacheCompensation)
}

func TestChannelStatusRefreshReplacesOpenBucketsAndExpiresOldHits(t *testing.T) {
	setupChannelStatusTest(t)
	const start = int64(1_700_000_100) // start of a five-minute bucket
	monitor := model.ChannelStatusMonitor{Group: "default", CacheHitThreshold: 50, CacheCompensation: 10}
	refresh := func(now int64) service.ChannelStatusCacheFigures {
		snapshot, err := service.BuildChannelStatusSnapshot([]model.ChannelStatusMonitor{monitor}, now)
		require.NoError(t, err)
		item := channelStatusItemOf(monitor, snapshot, true)
		if group := snapshot.Groups[monitor.Group]; group != nil {
			assert.Equal(t, item.ChannelStatusCacheFigures, service.ChannelStatusCacheFiguresOf(group.ModelCache["claude"], monitor))
		}
		return item.ChannelStatusCacheFigures
	}
	addChannelStatusCacheLog(t, "default", start-240, 100, `{"cache_tokens":50}`)
	addChannelStatusCacheLog(t, "default", start+10, 100, `{"cache_tokens":0}`)
	first := refresh(start + 60)
	assert.Equal(t, int64(200), first.CacheInputTokens)
	assert.Equal(t, int64(50), first.CacheReadTokens)
	addChannelStatusCacheLog(t, "default", start+70, 100, `{"cache_tokens":90}`)
	second := refresh(start + 120)
	assert.Equal(t, int64(300), second.CacheInputTokens)
	assert.Equal(t, int64(140), second.CacheReadTokens)
	// The first request falls out before the remaining two.
	last := refresh(start + service.ChannelStatusWindowSeconds - service.ChannelStatusBucketSeconds)
	assert.Equal(t, int64(200), last.CacheInputTokens)
	assert.Equal(t, int64(90), last.CacheReadTokens)
	empty := refresh(start + service.ChannelStatusWindowSeconds)
	assert.Zero(t, empty.CacheInputTokens)
	assert.Nil(t, empty.CacheHitRate)
	assert.Nil(t, empty.CacheDisplayRate)
}
