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
	"github.com/QuantumNous/new-api/setting"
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
	usable := setting.UserUsableGroups2JSONString()
	t.Cleanup(func() { require.NoError(t, setting.UpdateUserUsableGroupsByJSONString(usable)) })
	require.NoError(t, setting.UpdateUserUsableGroupsByJSONString(`{"default":"Default","vip":"VIP"}`))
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
	internal, vip := staff.Items[0], staff.Items[1]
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
	standard, premium := listed[0], listed[1]
	assert.True(t, premium.CacheEnabled)
	assert.Equal(t, int64(2300), premium.CacheReadTokens)
	assert.Equal(t, int64(3700), premium.CacheInputTokens)
	require.NotNil(t, premium.CacheHitRate)
	assert.InDelta(t, 2300.0*100/3700, *premium.CacheHitRate, 0.000001)
	require.NotNil(t, premium.CacheDisplayRate)
	assert.Equal(t, *premium.CacheHitRate, *premium.CacheDisplayRate)
	assert.False(t, standard.CacheEnabled)
	assert.Nil(t, standard.CacheHitRate)
	assert.Nil(t, standard.CacheDisplayRate)
	assert.Zero(t, standard.CacheInputTokens)
	assert.Zero(t, standard.CacheReadTokens)

	// An older console can change a positive threshold without changing the rate.
	updated := callChannelStatus(t, UpdateChannelStatusMonitor, http.MethodPut, common.RoleRootUser,
		gin.Params{{Key: "id", Value: strconv.Itoa(vip.Id)}}, `{"group":"vip","public_name":"VIP","public_enabled":true,"cache_hit_threshold":30}`)
	require.True(t, updated.Success, updated.Message)
	assert.Equal(t, premium.ChannelStatusMetrics, items()[1].ChannelStatusMetrics)
	updated = callChannelStatus(t, UpdateChannelStatusMonitor, http.MethodPut, common.RoleRootUser,
		gin.Params{{Key: "id", Value: strconv.Itoa(vip.Id)}}, `{"group":"vip","public_name":"VIP","public_enabled":true,"cache_enabled":false,"cache_hit_threshold":30}`)
	require.True(t, updated.Success, updated.Message)
	assert.Equal(t, service.ChannelStatusMetrics{}, items()[1].ChannelStatusMetrics)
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
	figures := service.ChannelStatusMetricsOf(group.Usage, monitor)
	assert.Equal(t, int64(100), figures.CacheReadTokens)
	assert.Equal(t, int64(400), figures.CacheInputTokens)
	require.NotNil(t, figures.CacheHitRate)
	assert.Equal(t, 25.0, *figures.CacheHitRate)
	uncached := service.ChannelStatusMetricsOf(group.ModelUsage["uncached"], monitor)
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
	assert.Equal(t, item.ChannelStatusMetrics, data.Monitor.ChannelStatusMetrics)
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

func TestChannelStatusCountsRequestsInsteadOfBillingEvents(t *testing.T) {
	setupChannelStatusTest(t)
	const now int64 = 1_800_000_101
	const task = `{"task_id":"task-1","model_price":0.2}`
	const adjustment = `{"task_id":"task-1","pre_consumed_quota":100,"actual_quota":150}`
	const failed = `{"stream_status":{"response_status":"failed","end_reason":"done"},"frt":4000,"cache_tokens":900}`
	logs := []model.Log{
		{Type: model.LogTypeConsume, Group: "vip", ModelName: "image", RequestId: "submission", Quota: 100, Other: task},
		{Type: model.LogTypeConsume, Group: "vip", ModelName: "image", RequestId: "separate-billing-id", Quota: 50, Other: adjustment},
		{Type: model.LogTypeError, Group: "vip", ModelName: "gpt", RequestId: "failure", Other: `{"status_code":502}`},
		{Type: model.LogTypeConsume, Group: "vip", ModelName: "gpt", RequestId: "failure", IsStream: true, PromptTokens: 1000, UseTime: 12, Other: failed},
		{Type: model.LogTypeConsume, Group: "vip", ModelName: "gpt", RequestId: "only-failed-stream", IsStream: true, Other: failed},
		{Type: model.LogTypeConsume, Group: "vip", ModelName: "gpt", RequestId: "recovered", IsStream: true, Other: failed},
		{Type: model.LogTypeConsume, Group: "vip", ModelName: "gpt", RequestId: "recovered", IsStream: true, PromptTokens: 100, UseTime: 2, Other: `{"stream_status":{"response_status":"completed"},"frt":250,"cache_tokens":75}`},
		{Type: model.LogTypeError, Group: "vip", ModelName: "gpt", RequestId: "cross-group", Other: `{"status_code":503}`},
		{Type: model.LogTypeConsume, Group: "unmonitored", RequestId: "cross-group"},
		{Type: model.LogTypeError, Group: "vip", ModelName: "gpt", RequestId: "no-recovery", Other: `{"status_code":503}`},
		{Type: model.LogTypeConsume, Group: "unmonitored", RequestId: "no-recovery", Other: adjustment},
		{Type: model.LogTypeConsume, Group: "unmonitored", RequestId: "no-recovery", IsStream: true, Other: failed},
		{Type: model.LogTypeConsume, Group: "spare", ModelName: "stream", IsStream: true, Other: failed},
		{Type: model.LogTypeConsume, Group: "spare", ModelName: "image", Other: adjustment},
	}
	for i := range logs {
		logs[i].CreatedAt = now - 30 + int64(i)
	}
	require.NoError(t, model.LOG_DB.Create(&logs).Error)
	monitors := []model.ChannelStatusMonitor{{Group: "vip", CacheHitThreshold: 1}, {Group: "spare"}}
	snapshot, err := service.BuildChannelStatusSnapshot(monitors, now)
	require.NoError(t, err)
	stats := snapshot.Groups["vip"]
	require.NotNil(t, stats)
	assert.Equal(t, service.ChannelStatusTally{Success: 2, Failure: 3, DurationSum: 2}, stats.Total)
	assert.Equal(t, stats.Total, stats.Buckets[11])
	assert.Equal(t, &service.ChannelStatusTally{Success: 1}, stats.Models["image"])
	assert.Equal(t, &service.ChannelStatusTally{Success: 1, Failure: 3, DurationSum: 2}, stats.Models["gpt"])
	assert.Equal(t, service.ChannelStatusUsage{Read: 75, Input: 100, FirstTokenSumMs: 250, FirstTokenSamples: 1}, stats.Usage)
	assert.Equal(t, stats.Usage, stats.ModelUsage["gpt"])
	uncached := snapshot.Groups["spare"]
	require.NotNil(t, uncached)
	assert.Equal(t, service.ChannelStatusTally{Failure: 1}, uncached.Total)
	assert.NotContains(t, uncached.Models, "image")
	assert.Zero(t, uncached.Usage.FirstTokenSamples)
}

func TestChannelStatusRollingHourUsesTheActualRefreshTime(t *testing.T) {
	setupChannelStatusTest(t)
	now := time.Date(2026, 12, 14, 12, 0, 1, 0, time.UTC).Unix()
	monitor := model.ChannelStatusMonitor{Group: "edge", CacheHitThreshold: 1}
	addChannelStatusCacheLog(t, "edge", now-3600, 999, `{"cache_tokens":999}`)
	addChannelStatusCacheLog(t, "edge", now-3480, 100, `{"cache_tokens":80}`)
	addChannelStatusLog(t, "edge", "claude", model.LogTypeError, now-3479, "old-failure", 502)
	addChannelStatusLog(t, "edge", "claude", model.LogTypeConsume, now-3299, "second-bar", 0)
	addChannelStatusLog(t, "edge", "claude", model.LogTypeError, now-60, "later-retry", 503)
	addChannelStatusLog(t, "edge", "claude", model.LogTypeConsume, now, "latest", 0)
	addChannelStatusLog(t, "edge", "claude", model.LogTypeConsume, now+1, "later-retry", 0)
	addChannelStatusLog(t, "edge", "claude", model.LogTypeError, now+1, "future", 500)

	snapshot, err := service.BuildChannelStatusSnapshot([]model.ChannelStatusMonitor{monitor}, now)
	require.NoError(t, err)
	assert.Equal(t, now-3600, snapshot.WindowStart)
	item := channelStatusItemOf(monitor, snapshot, true)
	require.Len(t, item.Timeline, 12)
	assert.Equal(t, now, item.Timeline[11].StartAt+service.ChannelStatusBucketSeconds)
	assert.EqualValues(t, 3, item.SuccessCount)
	assert.EqualValues(t, 2, item.FailureCount)
	assert.EqualValues(t, 1, item.Timeline[0].SuccessCount)
	assert.EqualValues(t, 1, item.Timeline[0].FailureCount)
	assert.EqualValues(t, 1, item.Timeline[1].SuccessCount)
	assert.EqualValues(t, 1, item.Timeline[11].SuccessCount)
	assert.EqualValues(t, 1, item.Timeline[11].FailureCount)
	assert.EqualValues(t, 100, item.CacheInputTokens)
	assert.EqualValues(t, 80, item.CacheReadTokens)

	// Sliding by two minutes expires the first sample, moves the second
	// bar's success into the first, and includes the actual retry.
	next, err := service.BuildChannelStatusSnapshot([]model.ChannelStatusMonitor{monitor}, now+120)
	require.NoError(t, err)
	moved := channelStatusItemOf(monitor, next, true)
	assert.EqualValues(t, 3, moved.SuccessCount)
	assert.EqualValues(t, 2, moved.FailureCount)
	assert.EqualValues(t, 1, moved.Timeline[0].SuccessCount)
	assert.Zero(t, moved.Timeline[1].SuccessCount)
	assert.EqualValues(t, 2, moved.Timeline[11].SuccessCount)
	assert.Zero(t, moved.CacheInputTokens)
}

func TestChannelStatusRefreshReplacesOpenBucketsAndExpiresOldHits(t *testing.T) {
	setupChannelStatusTest(t)
	const start = int64(1_700_000_100) // start of a five-minute bucket
	monitor := model.ChannelStatusMonitor{Group: "default", CacheHitThreshold: 50, CacheCompensation: 10}
	refresh := func(now int64) service.ChannelStatusMetrics {
		snapshot, err := service.BuildChannelStatusSnapshot([]model.ChannelStatusMonitor{monitor}, now)
		require.NoError(t, err)
		item := channelStatusItemOf(monitor, snapshot, true)
		if group := snapshot.Groups[monitor.Group]; group != nil {
			assert.Equal(t, item.ChannelStatusMetrics, service.ChannelStatusMetricsOf(group.ModelUsage["claude"], monitor))
		}
		return item.ChannelStatusMetrics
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
	last := refresh(start + service.ChannelStatusWindowSeconds - 120)
	assert.Equal(t, int64(200), last.CacheInputTokens)
	assert.Equal(t, int64(90), last.CacheReadTokens)
	empty := refresh(start + service.ChannelStatusWindowSeconds + 70)
	assert.Zero(t, empty.CacheInputTokens)
	assert.Nil(t, empty.CacheHitRate)
	assert.Nil(t, empty.CacheDisplayRate)
}

func TestChannelStatusFirstTokenUsesValidStreamsEvenWithCacheOff(t *testing.T) {
	setupChannelStatusTest(t)
	now := time.Now().Unix()
	logs := []model.Log{
		{Group: "vip", ModelName: "alpha", IsStream: true, Other: `{"frt":1200,"cache_tokens":30}`, CreatedAt: now - 1800},
		{Group: "vip", ModelName: "alpha", IsStream: true, Other: `{"frt":2000}`},
		{Group: "vip", ModelName: "beta", IsStream: true, Other: `{"frt":800}`},
		{Group: "vip", ModelName: "alpha", IsStream: false, Other: `{"frt":7000}`},
		{Group: "vip", ModelName: "other", IsStream: true, Other: `{"frt":-1000}`},
		{Group: "vip", ModelName: "other", IsStream: true, Other: `{"frt":0}`},
		{Group: "vip", ModelName: "other", IsStream: true, Other: `{"frt":"bad","cache_tokens":50}`},
		{Group: "vip", ModelName: "other", IsStream: true, Other: `{}`},
		{Group: "vip", ModelName: "other", IsStream: true, Other: `{"frt":9000,"status_code":502}`, Type: model.LogTypeError},
		{Group: "vip", ModelName: "alpha", IsStream: true, Other: `{"frt":5000}`, CreatedAt: now - 4000},
	}
	for i := range logs {
		if logs[i].Type == 0 {
			logs[i].Type = model.LogTypeConsume
		}
		if logs[i].CreatedAt == 0 {
			logs[i].CreatedAt = now - 10
		}
		logs[i].PromptTokens = 100
		logs[i].UseTime = 20
	}
	require.NoError(t, model.LOG_DB.Create(&logs).Error)
	created := callChannelStatus(t, CreateChannelStatusMonitor, http.MethodPost, common.RoleRootUser, nil,
		`{"group":"vip","public_name":"Premium","public_enabled":true,"cache_enabled":false,"first_token_compensation_ms":500,"first_token_floor_ms":1000}`)
	require.True(t, created.Success, created.Message)
	var monitor model.ChannelStatusMonitor
	require.NoError(t, common.Unmarshal(created.Data, &monitor))
	params := gin.Params{{Key: "id", Value: strconv.Itoa(monitor.Id)}}
	type timing struct {
		Average *float64 `json:"average_first_token_ms"`
		Display *float64 `json:"display_first_token_ms"`
		Samples int64    `json:"first_token_samples"`
	}
	detail := callChannelStatus(t, GetChannelStatusDetail, http.MethodGet, common.RoleCommonUser, params, "")
	require.True(t, detail.Success, detail.Message)
	var got struct {
		Monitor timing `json:"monitor"`
		Models  []struct {
			timing
			Model string `json:"model"`
		} `json:"models"`
	}
	require.NoError(t, common.Unmarshal(detail.Data, &got))
	require.Equal(t, int64(3), got.Monitor.Samples)
	require.NotNil(t, got.Monitor.Average)
	require.NotNil(t, got.Monitor.Display)
	assert.InDelta(t, 4000.0/3, *got.Monitor.Average, 0.001)
	assert.Equal(t, 1000.0, *got.Monitor.Display)
	assert.NotContains(t, string(detail.Data), "first_token_compensation_ms")
	assert.NotContains(t, string(detail.Data), "first_token_floor_ms")
	perModel := map[string]timing{}
	for _, m := range got.Models {
		perModel[m.Model] = m.timing
	}
	require.Len(t, perModel, 3)
	require.NotNil(t, perModel["alpha"].Display)
	assert.Equal(t, 1100.0, *perModel["alpha"].Display)
	require.NotNil(t, perModel["beta"].Display)
	assert.Equal(t, 800.0, *perModel["beta"].Display, "a fast model must not be slowed to the floor")
	assert.Nil(t, perModel["other"].Average)
	assert.Nil(t, perModel["other"].Display)

	for _, invalid := range []string{`"first_token_compensation_ms":-1`, `"first_token_floor_ms":-1`, `"first_token_floor_ms":1.2`} {
		rejected := callChannelStatus(t, UpdateChannelStatusMonitor, http.MethodPut, common.RoleRootUser, params,
			`{"group":"vip","public_name":"Premium",`+invalid+`}`)
		assert.False(t, rejected.Success, invalid)
	}
	// Older clients must leave timing settings intact when enabling cache.
	saved := callChannelStatus(t, UpdateChannelStatusMonitor, http.MethodPut, common.RoleRootUser, params,
		`{"group":"vip","public_name":"Premium","public_enabled":true,"cache_enabled":true}`)
	require.True(t, saved.Success, saved.Message)
	list := callChannelStatus(t, GetChannelStatus, http.MethodGet, common.RoleRootUser, nil, "")
	require.True(t, list.Success, list.Message)
	assert.Contains(t, string(list.Data), `"first_token_compensation_ms":500`)
	assert.Contains(t, string(list.Data), `"first_token_floor_ms":1000`)
	assert.Contains(t, string(list.Data), `"display_first_token_ms":1000`)
	assert.Contains(t, string(list.Data), `"cache_read_tokens":80`)
	assert.Contains(t, string(list.Data), `"cache_input_tokens":800`)
	saved = callChannelStatus(t, UpdateChannelStatusMonitor, http.MethodPut, common.RoleRootUser, params,
		`{"group":"vip","public_name":"Premium","public_enabled":true,"cache_enabled":true,"first_token_compensation_ms":0,"first_token_floor_ms":0}`)
	require.True(t, saved.Success, saved.Message)
	detail = callChannelStatus(t, GetChannelStatusDetail, http.MethodGet, common.RoleCommonUser, params, "")
	require.NoError(t, common.Unmarshal(detail.Data, &got))
	assert.Equal(t, got.Monitor.Average, got.Monitor.Display)
}

func TestChannelStatusSortsByVisiblePricesWithoutRevealingGroups(t *testing.T) {
	setupChannelStatusTest(t)
	for _, g := range []string{"vip", "default", "spare"} {
		require.NoError(t, model.SaveChannelStatusMonitor(&model.ChannelStatusMonitor{Group: g, PublicName: "Route " + strconv.Itoa(len(g)), PublicEnabled: g != "spare"}))
	}
	previous := ratio_setting.GroupGroupRatio2JSONString()
	t.Cleanup(func() { require.NoError(t, ratio_setting.UpdateGroupGroupRatioByJSONString(previous)) })
	require.NoError(t, ratio_setting.UpdateGroupGroupRatioByJSONString(`{"vip":{"vip":0.15}}`))
	list := callChannelStatus(t, GetChannelStatus, http.MethodGet, common.RoleCommonUser, nil, "")
	require.True(t, list.Success, list.Message)
	var result struct {
		Items []struct {
			Name     string   `json:"public_name"`
			Group    string   `json:"group"`
			Ratio    *float64 `json:"group_ratio"`
			Original *float64 `json:"original_group_ratio"`
		} `json:"items"`
	}
	require.NoError(t, common.Unmarshal(list.Data, &result))
	require.Len(t, result.Items, 2)
	require.NotNil(t, result.Items[0].Ratio)
	assert.Equal(t, "Route 7", result.Items[0].Name)
	assert.Equal(t, 1.0, *result.Items[0].Ratio)
	assert.Empty(t, result.Items[0].Group)
	assert.Nil(t, result.Items[0].Original)
	recorder := httptest.NewRecorder()
	ctx, _ := gin.CreateTestContext(recorder)
	ctx.Request = httptest.NewRequest(http.MethodGet, "/", nil)
	ctx.Set("id", 1)
	ctx.Set("role", common.RoleCommonUser)
	ctx.Set("user_group", "vip")
	GetChannelStatus(ctx)
	var viewer ticketResponse
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &viewer))
	require.NoError(t, common.Unmarshal(viewer.Data, &result))
	require.Len(t, result.Items, 2)
	assert.Equal(t, "Route 3", result.Items[0].Name)
	require.NotNil(t, result.Items[0].Ratio)
	require.NotNil(t, result.Items[0].Original)
	assert.Equal(t, 0.15, *result.Items[0].Ratio)
	assert.Equal(t, 2.0, *result.Items[0].Original)
	assert.NotContains(t, string(viewer.Data), `"vip"`)
}

func TestChannelStatusManualOrderIsAtomicAndCanReturnToPriceOrder(t *testing.T) {
	setupChannelStatusTest(t)
	for _, g := range []string{"vip", "default", "spare"} {
		require.NoError(t, model.SaveChannelStatusMonitor(&model.ChannelStatusMonitor{Group: g, PublicName: g, PublicEnabled: g != "spare"}))
	}
	order := func(body string) ticketResponse {
		return callChannelStatus(t, UpdateChannelStatusOrder, http.MethodPut, common.RoleRootUser, nil, body)
	}
	names := func(role int) []string {
		got := callChannelStatus(t, GetChannelStatus, http.MethodGet, role, nil, "")
		require.True(t, got.Success, got.Message)
		var data channelStatusTestResponse
		require.NoError(t, common.Unmarshal(got.Data, &data))
		var result []string
		for _, item := range data.Items {
			result = append(result, item.PublicName)
		}
		return result
	}
	assert.Equal(t, []string{"default", "spare", "vip"}, names(common.RoleRootUser))
	require.True(t, order(`{"ids":[3,1,2]}`).Success)
	assert.Equal(t, []string{"vip", "default"}, names(common.RoleCommonUser))
	for _, body := range []string{`{}`, `{"ids":null}`, `{"ids":[1,1,3]}`, `{"ids":[1,2]}`, `{"ids":[1,2,99]}`} {
		assert.False(t, order(body).Success, body)
	}
	edited := callChannelStatus(t, UpdateChannelStatusMonitor, http.MethodPut, common.RoleRootUser, gin.Params{{Key: "id", Value: "1"}},
		`{"group":"vip","public_name":"VIP 2","public_enabled":true,"first_token_floor_ms":150}`)
	require.True(t, edited.Success, edited.Message)
	assert.Equal(t, []string{"spare", "VIP 2", "default"}, names(common.RoleRootUser))
	public := callChannelStatus(t, GetChannelStatusPublicSummary, http.MethodGet, 0, nil, "")
	require.True(t, public.Success)
	var summary struct {
		Monitors []struct {
			Name string `json:"public_name"`
		} `json:"monitors"`
	}
	require.NoError(t, common.Unmarshal(public.Data, &summary))
	require.Len(t, summary.Monitors, 2)
	assert.Equal(t, "VIP 2", summary.Monitors[0].Name)
	assert.Equal(t, "default", summary.Monitors[1].Name)
	require.True(t, order(`{"ids":[]}`).Success)
	assert.Equal(t, []string{"default", "VIP 2"}, names(common.RoleCommonUser))
}
