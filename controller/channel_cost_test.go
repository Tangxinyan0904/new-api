package controller

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/QuantumNous/new-api/setting/ratio_setting"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

type channelCostResponse struct {
	Success    bool            `json:"success"`
	MessageKey string          `json:"message_key"`
	Data       json.RawMessage `json:"data"`
}

type channelCostStats struct {
	Groups    []channelCostGroup      `json:"groups"`
	Available []channelCostChannelRef `json:"available_channels"`
}

// setupChannelCostTestDB also configures the group ratios "default" at 1 and
// "vip" at 0.5.
func setupChannelCostTestDB(t *testing.T) *gorm.DB {
	t.Helper()
	db := setupModelListControllerTestDB(t)
	require.NoError(t, db.AutoMigrate(&model.Log{}, &model.ChannelCostHourly{}, &model.ChannelCostSnapshot{}, &model.SystemTask{}, &model.SystemTaskLock{}, &model.ChannelUpstreamBilling{}, &model.UpstreamBillingAccount{}, &model.UpstreamBillingAccountChannel{}, &model.Option{}, &model.AuditLog{}))
	common.OptionMapRWMutex.Lock()
	if common.OptionMap == nil {
		common.OptionMap = map[string]string{}
	}
	common.OptionMapRWMutex.Unlock()
	savedGroupRatios := ratio_setting.GroupRatio2JSONString()
	require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(`{"default":1,"vip":0.5}`))
	t.Cleanup(func() {
		require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(savedGroupRatios))
		require.NoError(t, model.UpdateOptionsBulk(map[string]string{channelCostChannelRatiosOption: "{}"}))
	})
	return db
}

func callChannelCost(t *testing.T, handler gin.HandlerFunc, method, target string, params gin.Params, body string) channelCostResponse {
	t.Helper()
	recorder := httptest.NewRecorder()
	ctx, _ := gin.CreateTestContext(recorder)
	ctx.Request = httptest.NewRequest(method, target, strings.NewReader(body))
	ctx.Params = params
	ctx.Set("id", 1)
	ctx.Set("role", common.RoleRootUser)
	handler(ctx)
	var response channelCostResponse
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
	return response
}

func TestRebuildChannelCostHourSplitsGroupsAtTheChargedRatio(t *testing.T) {
	db := setupChannelCostTestDB(t)
	const hour int64 = 1_790_000_000 - 1_790_000_000%3600
	require.NoError(t, db.Create(&[]model.Log{
		{ChannelId: 1, Group: "vip", Type: model.LogTypeConsume, Quota: 100, CreatedAt: hour, Other: `{"group_ratio":0.5,"user_group_ratio":-1}`},
		// A user group special ratio is what the request was charged at.
		{ChannelId: 1, Group: "vip", Type: model.LogTypeConsume, Quota: 40, CreatedAt: hour + 3599, Other: `{"group_ratio":0.4,"user_group_ratio":0.4}`},
		{ChannelId: 1, Group: "vip", Type: model.LogTypeRefund, Quota: 50, CreatedAt: hour + 10, Other: `{"group_ratio":0.5}`},
		{ChannelId: 1, Group: "default", Type: model.LogTypeConsume, Quota: 60, CreatedAt: hour + 20, Other: `{"group_ratio":"0.25"}`},
		// Without a recorded ratio: the group's current ratio, or 1 if it has none.
		{ChannelId: 2, Group: "vip", Type: model.LogTypeConsume, Quota: 70, CreatedAt: hour + 30},
		{ChannelId: 2, Group: "retired", Type: model.LogTypeConsume, Quota: 9, CreatedAt: hour + 40, Other: "{}"},
		{ChannelId: 1, Group: "vip", Type: model.LogTypeTopup, Quota: 5000, CreatedAt: hour + 50},
		{ChannelId: 0, Group: "vip", Type: model.LogTypeConsume, Quota: 10, CreatedAt: hour + 60},
		{ChannelId: 1, Group: "vip", Type: model.LogTypeConsume, Quota: 999, CreatedAt: hour + 3600},
	}).Error)

	require.NoError(t, model.RebuildChannelCostHour(hour))
	require.NoError(t, db.Create(&model.Log{ChannelId: 2, Group: "vip", Type: model.LogTypeConsume, Quota: 5, CreatedAt: hour + 70}).Error)
	require.NoError(t, model.RebuildChannelCostHour(hour))

	var buckets []model.ChannelCostHourly
	require.NoError(t, db.Order("group_name, channel_id").Find(&buckets).Error)
	got := make([]model.ChannelCostHourly, 0, len(buckets))
	for _, bucket := range buckets {
		assert.Equal(t, hour, bucket.BucketStart)
		bucket.Id, bucket.BucketStart = 0, 0
		got = append(got, bucket)
	}
	assert.Equal(t, []model.ChannelCostHourly{
		{Group: "default", ChannelId: 1, Quota: 60, BaseQuota: 240},
		{Group: "retired", ChannelId: 2, Quota: 9, BaseQuota: 9},
		{Group: "vip", ChannelId: 1, Quota: 90, BaseQuota: 200},
		{Group: "vip", ChannelId: 2, Quota: 75, BaseQuota: 150},
	}, got, "a rebuild replaces the hour instead of adding to it")
}

func TestGetChannelCostStatsListsChannelsUnderEachGroup(t *testing.T) {
	db := setupChannelCostTestDB(t)
	now := common.GetTimestamp()
	today := now - now%3600 - 5*3600
	yesterday := today - 24*3600
	week := today - 6*24*3600
	require.NoError(t, db.Create(&[]model.Channel{
		{Id: 1, Name: "openai-main", Type: 1, Status: 1, Group: "default,vip"},
		{Id: 2, Name: "claude-backup", Type: 14, Status: 2, Group: "vip"},
		{Id: 3, Name: "idle", Type: 1, Status: 1, Group: "default"},
		{Id: 4, Name: "not routed yet", Type: 1, Status: 2},
	}).Error)
	require.NoError(t, db.Model(&model.Channel{}).Where("id = ?", 4).Update("group", "").Error)
	require.NoError(t, db.Create(&[]model.ChannelCostHourly{
		{BucketStart: today, Group: "vip", ChannelId: 1, Quota: 100, BaseQuota: 200},
		{BucketStart: yesterday, Group: "vip", ChannelId: 1, Quota: 300, BaseQuota: 600},
		{BucketStart: week, Group: "vip", ChannelId: 1, Quota: 1000, BaseQuota: 2000},
		{BucketStart: week - 3600, Group: "vip", ChannelId: 1, Quota: 9999, BaseQuota: 9999},
		{BucketStart: yesterday + 3600, Group: "vip", ChannelId: 2, Quota: 50, BaseQuota: 100},
		{BucketStart: today + 3600, Group: "default", ChannelId: 1, Quota: 20, BaseQuota: 20},
		// Channel 2 has since left "default"; its usage there still counts.
		{BucketStart: week, Group: "default", ChannelId: 2, Quota: 5, BaseQuota: 5},
		// Channel 9 was deleted; its usage is left out, so "legacy" is not listed.
		{BucketStart: today, Group: "legacy", ChannelId: 9, Quota: 7, BaseQuota: 7},
		{BucketStart: today, Group: "vip", ChannelId: 9, Quota: 70, BaseQuota: 70},
	}).Error)
	require.NoError(t, model.UpdateOptionsBulk(map[string]string{channelCostChannelRatiosOption: `{"1":0.4}`}))

	target := "/api/channel-cost/stats?today_start=" + strconv.FormatInt(today, 10) +
		"&yesterday_start=" + strconv.FormatInt(yesterday, 10) + "&week_start=" + strconv.FormatInt(week, 10)
	response := callChannelCost(t, GetChannelCostStats, http.MethodGet, target, nil, "")
	require.True(t, response.Success, string(response.Data))
	var stats channelCostStats
	require.NoError(t, common.Unmarshal(response.Data, &stats))
	assert.Equal(t, []channelCostChannelRef{{1, "openai-main"}, {2, "claude-backup"}, {3, "idle"}, {4, "not routed yet"}}, stats.Available)

	ratio := func(value float64) *float64 { return &value }
	assert.Equal(t, []channelCostGroup{
		{Name: "vip", Ratio: ratio(0.5), Channels: []channelCostChannel{
			{
				Id: 1, Name: "openai-main", Type: 1, Status: 1, Ratio: ratio(0.4),
				Today:     model.ChannelCostUsage{Quota: 100, BaseQuota: 200},
				Yesterday: model.ChannelCostUsage{Quota: 300, BaseQuota: 600},
				Week:      model.ChannelCostUsage{Quota: 1400, BaseQuota: 2800},
			},
			{
				Id: 2, Name: "claude-backup", Type: 14, Status: 2,
				Yesterday: model.ChannelCostUsage{Quota: 50, BaseQuota: 100},
				Week:      model.ChannelCostUsage{Quota: 50, BaseQuota: 100},
			},
		}},
		{Name: "default", Ratio: ratio(1), Channels: []channelCostChannel{
			{
				Id: 1, Name: "openai-main", Type: 1, Status: 1, Ratio: ratio(0.4),
				Today: model.ChannelCostUsage{Quota: 20, BaseQuota: 20},
				Week:  model.ChannelCostUsage{Quota: 20, BaseQuota: 20},
			},
			{
				Id: 2, Name: "claude-backup", Type: 14, Status: 2,
				Week: model.ChannelCostUsage{Quota: 5, BaseQuota: 5},
			},
			{Id: 3, Name: "idle", Type: 1, Status: 1},
		}},
	}, stats.Groups)
}

func TestGetChannelCostStatsRejectsInvalidRanges(t *testing.T) {
	setupChannelCostTestDB(t)
	now := common.GetTimestamp()
	day := int64(24 * 3600)
	tests := map[string][3]int64{
		"yesterday after today":  {now - day, now, now - 2*day},
		"week after yesterday":   {now - day, now - 2*day, now - day},
		"today in the future":    {now + day, now, now - 6*day},
		"range beyond retention": {now - day, now - 2*day, now - 30*day},
	}
	for name, starts := range tests {
		target := "/api/channel-cost/stats?today_start=" + strconv.FormatInt(starts[0], 10) +
			"&yesterday_start=" + strconv.FormatInt(starts[1], 10) + "&week_start=" + strconv.FormatInt(starts[2], 10)
		response := callChannelCost(t, GetChannelCostStats, http.MethodGet, target, nil, "")
		assert.False(t, response.Success, name)
		assert.Equal(t, "Invalid parameters", response.MessageKey, name)
	}
}

func TestCostMarginAlertSettings(t *testing.T) {
	db := setupChannelCostTestDB(t)
	saved := currentChannelCostSetting().MarginAlertPoints
	t.Cleanup(func() {
		require.NoError(t, model.UpdateOptionsBulk(map[string]string{channelCostMarginAlertOption: strconv.FormatFloat(saved, 'f', -1, 64)}))
	})
	require.Equal(t, 10., saved)
	response := callChannelCost(t, UpdateChannelCostMarginAlert, http.MethodPut, "/", nil, `{"margin_alert_points":7.5}`)
	require.True(t, response.Success)
	for _, body := range []string{`{}`, `{"margin_alert_points":0}`, `{"margin_alert_points":-5}`, `{"margin_alert_points":null}`, `{"margin_alert_points":"abc"}`} {
		result := callChannelCost(t, UpdateChannelCostMarginAlert, http.MethodPut, "/", nil, body)
		assert.False(t, result.Success, body)
	}
	result := callChannelCost(t, GetChannelCostStats, http.MethodGet, "/", nil, "")
	require.True(t, result.Success, result.MessageKey)
	var dashboard costDashboard
	require.NoError(t, common.Unmarshal(result.Data, &dashboard))
	require.NotNil(t, dashboard.Settings)
	assert.Equal(t, 7.5, dashboard.Settings.MarginAlertPoints)
	assert.Nil(t, dashboard.Snapshot)
	var tasks, events int64
	require.NoError(t, db.Model(&model.SystemTask{}).Where("type = ?", model.SystemTaskTypeChannelCost).Count(&tasks).Error)
	assert.Zero(t, tasks, "view-only thresholds cannot trigger collection")
	require.NoError(t, db.Model(&model.AuditLog{}).Where("action = ?", "option.update").Count(&events).Error)
	assert.EqualValues(t, 1, events)
}

func TestUpdateChannelCostRatio(t *testing.T) {
	db := setupChannelCostTestDB(t)
	require.NoError(t, db.Create(&model.Channel{Id: 5, Name: "upstream", Type: 1, Status: 1}).Error)
	idParam := gin.Params{{Key: "id", Value: "5"}}

	set := callChannelCost(t, UpdateChannelCostRatio, http.MethodPut, "/", idParam, `{"ratio":0.08}`)
	require.True(t, set.Success)
	assert.Equal(t, map[int]float64{5: 0.08}, operation_setting.GetChannelCostSetting().ChannelRatios)

	for body, key := range map[string]string{
		`{"ratio":-0.1}`: "Cost ratio must be between 0 and {{max}}",
		`{"ratio":101}`:  "Cost ratio must be between 0 and {{max}}",
		`not json`:       "Invalid parameters",
	} {
		response := callChannelCost(t, UpdateChannelCostRatio, http.MethodPut, "/", idParam, body)
		assert.False(t, response.Success, body)
		assert.Equal(t, key, response.MessageKey, body)
	}
	assert.Equal(t, map[int]float64{5: 0.08}, operation_setting.GetChannelCostSetting().ChannelRatios, "rejected input keeps the saved ratio")

	cleared := callChannelCost(t, UpdateChannelCostRatio, http.MethodPut, "/", idParam, `{"ratio":null}`)
	require.True(t, cleared.Success)
	assert.Empty(t, operation_setting.GetChannelCostSetting().ChannelRatios)

	missing := callChannelCost(t, UpdateChannelCostRatio, http.MethodPut, "/", gin.Params{{Key: "id", Value: "404"}}, `{"ratio":0.5}`)
	assert.False(t, missing.Success)
	assert.Equal(t, "Channel not found", missing.MessageKey)

	var audits int64
	require.NoError(t, db.Model(&model.AuditLog{}).Where("action = ?", "option.update").Count(&audits).Error)
	assert.Equal(t, int64(2), audits, "each saved change is audited")
}

// upstreamCostTestChannel creates channel 7 pointing at baseURL with key.
func upstreamCostTestChannel(t *testing.T, db *gorm.DB, baseURL, key string) {
	t.Helper()
	require.NoError(t, db.Create(&model.Channel{Id: 7, Name: "upstream", Type: 1, Key: key, BaseURL: &baseURL, Group: "default", Status: 1}).Error)
}

type upstreamCostTestItem struct {
	GroupRate *struct {
		Name      string  `json:"name"`
		Ratio     float64 `json:"ratio"`
		CostRatio float64 `json:"cost_ratio"`
	} `json:"group_rate"`
	Error *common.Message `json:"error"`
	Today struct {
		Usd   float64 `json:"usd"`
		Quota float64 `json:"quota"`
	} `json:"today"`
	Yesterday struct {
		Usd float64 `json:"usd"`
	} `json:"yesterday"`
	Week struct {
		Usd float64 `json:"usd"`
	} `json:"week"`
}

type upstreamAccountTestItem struct {
	Kind       string   `json:"kind"`
	ChannelIds []int    `json:"channel_ids"`
	Balance    float64  `json:"balance"`
	DailySpend float64  `json:"daily_spend"`
	DaysLeft   *float64 `json:"days_left"`
	Low        bool     `json:"low"`
}

var lastUpstreamAccounts []upstreamAccountTestItem

// Provider fixtures choose synthetic day boundaries. Run the collection step
// explicitly, then exercise the same read-only endpoint as the browser.
func publishUpstreamFixture(t *testing.T, todayStart int64) {
	t.Helper()
	now := common.GetTimestamp()
	catalog, err := loadCostCatalog(t.Context())
	require.NoError(t, err)
	data, err := catalog.collectUpstream(t.Context(), service.UpstreamCostRanges{
		Now: now, TodayStart: todayStart, YesterdayStart: todayStart - 86400, WeekStart: todayStart - 6*86400, Timezone: "Asia/Shanghai",
	}, nil)
	require.NoError(t, err)
	payload, err := common.Marshal(costDashboard{Upstream: data})
	require.NoError(t, err)
	require.NoError(t, model.PublishChannelCostSnapshot(t.Context(), &model.ChannelCostSnapshot{StartedAt: now, FinishedAt: now, Payload: payload}))
}

func getUpstreamCosts(t *testing.T, todayStart int64) upstreamCostTestItem {
	t.Helper()
	target := "/?refresh=true&timezone=Asia/Shanghai&today_start=" + strconv.FormatInt(todayStart, 10) +
		"&yesterday_start=" + strconv.FormatInt(todayStart-86400, 10) +
		"&week_start=" + strconv.FormatInt(todayStart-6*86400, 10)
	publishUpstreamFixture(t, todayStart)
	response := callChannelCost(t, GetChannelUpstreamCosts, http.MethodGet, target, nil, "")
	require.True(t, response.Success)
	var data struct {
		Channels []upstreamCostTestItem    `json:"channels"`
		Accounts []upstreamAccountTestItem `json:"accounts"`
	}
	require.NoError(t, common.Unmarshal(response.Data, &data))
	require.Len(t, data.Channels, 1)
	lastUpstreamAccounts = data.Accounts
	return data.Channels[0]
}

type sub2APIUsageTransport func(*http.Request) (*http.Response, error)

func (send sub2APIUsageTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	return send(r)
}

func TestSub2APIKeyBillingRefresh(t *testing.T) {
	const pending = `{"statistics":{"daily_usage":{"state":"pending","refreshing":true}}}`
	base := "https://billing.example.test"
	channel := &model.Channel{BaseURL: &base, Key: "billing-fixture"}
	billing := model.ChannelUpstreamBilling{Kind: model.UpstreamBillingSub2API}
	// Keep the fake transport off the default client shared with other tests.
	settings := channel.GetSetting()
	settings.Proxy = "http://usage-proxy.example.test:8080"
	channel.SetSetting(settings)
	client, err := service.GetHttpClientWithProxy(settings.Proxy)
	require.NoError(t, err)
	original := client.Transport
	t.Cleanup(func() { client.Transport = original })

	t.Run("save waits for a pending report and accepts an empty day", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			calls := 0
			client.Transport = sub2APIUsageTransport(func(r *http.Request) (*http.Response, error) {
				assert.Equal(t, "/v1/usage?days=1&timezone=UTC", r.URL.RequestURI())
				assert.Equal(t, "Bearer billing-fixture", r.Header.Get("Authorization"))
				calls++
				body := pending
				if calls > 1 {
					body = `{"daily_usage":[],"statistics":{"daily_usage":{"state":"fresh","refreshing":false}}}`
				}
				return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
			})
			require.NoError(t, service.CheckChannelUpstreamBilling(t.Context(), channel, &billing))
			assert.Equal(t, 2, calls)
		})
	})

	t.Run("slow responses and refreshing windows keep the verified charges", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			calls := map[string]int{}
			client.Transport = sub2APIUsageTransport(func(r *http.Request) (*http.Response, error) {
				if r.URL.Path == "/v1/sub2api/billing" {
					return &http.Response{StatusCode: 404, Body: http.NoBody}, nil
				}
				assert.Equal(t, "Asia/Shanghai", r.URL.Query().Get("timezone"))
				days := r.URL.Query().Get("days")
				calls[days]++
				var body string
				switch days {
				case "1":
					select {
					case <-time.After(25 * time.Second):
					case <-r.Context().Done():
						return nil, r.Context().Err()
					}
					body = `{"daily_usage":[{"actual_cost":0.24}],"remaining":274.5,"statistics":[]}`
				case "2":
					body = `{"daily_usage":[{"actual_cost":5.16},{"actual_cost":0.24}],"statistics":{"daily_usage":{"state":"stale","refreshing":true}}}`
				case "7":
					body = `{"daily_usage":[],"statistics":{"daily_usage":{"state":"pending","refreshing":true}}}`
					if calls[days] > 1 {
						body = `{"daily_usage":[{"actual_cost":20.52},{"actual_cost":5.16},{"actual_cost":0.24}],"statistics":{"daily_usage":{"state":"fresh"}}}`
					}
				}
				return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
			})
			cost, err := service.QueryChannelUpstreamCost(t.Context(), channel, billing, service.UpstreamCostRanges{Timezone: "Asia/Shanghai"})
			require.NoError(t, err)
			assert.Equal(t, map[string]int{"1": 1, "2": 1, "7": 2}, calls)
			assert.InDelta(t, 0.24, cost.Today, 1e-9)
			assert.InDelta(t, 5.16, cost.Yesterday, 1e-9)
			assert.InDelta(t, 25.92, cost.Week, 1e-9)
			require.NotNil(t, cost.Balance)
			assert.Equal(t, 274.5, *cost.Balance)
		})
	})

	t.Run("a pending report never becomes a zero bill or a version warning", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			client.Transport = sub2APIUsageTransport(func(r *http.Request) (*http.Response, error) {
				return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(pending))}, nil
			})
			ctx, cancel := context.WithTimeout(t.Context(), 65*time.Second)
			defer cancel()
			_, err := service.QueryChannelUpstreamCost(ctx, channel, billing, service.UpstreamCostRanges{Timezone: "Asia/Shanghai"})
			require.Error(t, err)
			assert.Equal(t, "Daily usage is not ready yet. Please try again later.", upstreamCollectionError(err).Key)
			assert.NoError(t, ctx.Err())
		})
	})

	t.Run("slow refreshes share a single one-minute deadline", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			start := time.Now()
			client.Transport = sub2APIUsageTransport(func(r *http.Request) (*http.Response, error) {
				select {
				case <-time.After(35 * time.Second):
					return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(pending))}, nil
				case <-r.Context().Done():
					return nil, r.Context().Err()
				}
			})
			err := service.CheckChannelUpstreamBilling(t.Context(), channel, &billing)
			require.Error(t, err)
			assert.Equal(t, "Daily usage is not ready yet. Please try again later.", upstreamCollectionError(err).Key)
			assert.Equal(t, time.Minute, time.Since(start))
		})
	})

	t.Run("cancelling while waiting stops the retry", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			calls := 0
			client.Transport = sub2APIUsageTransport(func(r *http.Request) (*http.Response, error) {
				calls++
				time.AfterFunc(time.Millisecond, cancel)
				return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(pending))}, nil
			})
			err := service.CheckChannelUpstreamBilling(ctx, channel, &billing)
			require.ErrorIs(t, err, context.Canceled)
			assert.Equal(t, 1, calls)
		})
	})
}

func TestChannelUpstreamBillingReadsSub2APISpend(t *testing.T) {
	db := setupChannelCostTestDB(t)
	reportsDaily := true
	var timezones []string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/usage" || r.Header.Get("Authorization") != "Bearer sk-good" {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":{"message":"Invalid API key"}}`))
			return
		}
		timezones = append(timezones, r.URL.Query().Get("timezone"))
		if !reportsDaily {
			_, _ = w.Write([]byte(`{"mode":"unrestricted","balance":10}`))
			return
		}
		// Windows start at the viewer's midnight: today 2.5, yesterday 1.5.
		days := map[string]string{
			"1": `[{"actual_cost":2.5}]`,
			"2": `[{"actual_cost":1.5},{"actual_cost":2.5}]`,
			"7": `[{"actual_cost":6},{"actual_cost":4}]`,
		}[r.URL.Query().Get("days")]
		_, _ = w.Write([]byte(`{"mode":"unrestricted","remaining":10,"daily_usage":` + days + `}`))
	}))
	defer upstream.Close()
	upstreamCostTestChannel(t, db, upstream.URL, "sk-good")
	idParams := gin.Params{{Key: "id", Value: "7"}}

	reportsDaily = false
	old := callChannelCost(t, UpdateChannelUpstreamBilling, http.MethodPut, "/", idParams, `{"kind":"sub2api","usd_rate":0.5}`)
	assert.Equal(t, "This sub2api does not report daily usage. Update it to a newer version.", old.MessageKey)
	reportsDaily = true
	assert.Equal(t, "The dollar rate must be greater than 0 and at most {{max}}",
		callChannelCost(t, UpdateChannelUpstreamBilling, http.MethodPut, "/", idParams, `{"kind":"sub2api","usd_rate":0}`).MessageKey)
	saved := callChannelCost(t, UpdateChannelUpstreamBilling, http.MethodPut, "/", idParams, `{"kind":"sub2api","usd_rate":0.5}`)
	require.True(t, saved.Success, saved.MessageKey)

	todayStart := common.GetTimestamp() - 3600
	item := getUpstreamCosts(t, todayStart)
	require.Nil(t, item.Error)
	assert.InDelta(t, 2.5, item.Today.Usd, 1e-9)
	assert.InDelta(t, 2.5*0.5*common.QuotaPerUnit, item.Today.Quota, 1e-6)
	assert.InDelta(t, 1.5, item.Yesterday.Usd, 1e-9)
	assert.InDelta(t, 10, item.Week.Usd, 1e-9)
	assert.Contains(t, timezones, "Asia/Shanghai")
	// 4 dollars over the 25 hours since yesterday's start, against 10 left.
	require.Len(t, lastUpstreamAccounts, 1)
	account := lastUpstreamAccounts[0]
	assert.Equal(t, []int{7}, account.ChannelIds)
	assert.InDelta(t, 10, account.Balance, 1e-9)
	assert.InDelta(t, 4*24.0/25, account.DailySpend, 0.01)
	require.NotNil(t, account.DaysLeft)
	assert.InDelta(t, 10/(4*24.0/25), *account.DaysLeft, 0.01)
	assert.False(t, account.Low)

	require.NoError(t, db.Model(&model.Channel{}).Where("id = 7").Update("key", "sk-revoked").Error)
	failed := getUpstreamCosts(t, todayStart)
	require.NotNil(t, failed.Error)
	assert.Equal(t, "Upstream billing request failed (HTTP {{status}}).", failed.Error.Key)
	assert.EqualValues(t, http.StatusUnauthorized, failed.Error.Params["status"])
	assert.NotContains(t, failed.Error.Params, "error", "upstream response bodies must not be stored")

	// A deleted channel is left out of the upstream bills too.
	require.NoError(t, db.Delete(&model.Channel{}, 7).Error)
	publishUpstreamFixture(t, todayStart)
	report := callChannelCost(t, GetChannelUpstreamCosts, http.MethodGet, "/?refresh=true&timezone=Asia/Shanghai&today_start="+strconv.FormatInt(todayStart, 10)+
		"&yesterday_start="+strconv.FormatInt(todayStart-86400, 10)+"&week_start="+strconv.FormatInt(todayStart-6*86400, 10), nil, "")
	require.True(t, report.Success)
	assert.Contains(t, string(report.Data), `"channels":[]`)

	cleared := callChannelCost(t, UpdateChannelUpstreamBilling, http.MethodPut, "/", idParams, `{"kind":""}`)
	require.True(t, cleared.Success)
	billings, err := model.GetChannelUpstreamBillings()
	require.NoError(t, err)
	assert.NotContains(t, billings, 7)
}

func TestChannelUpstreamBillingReadsNewAPIAccountStats(t *testing.T) {
	db := setupChannelCostTestDB(t)
	todayStart := common.GetTimestamp() - 3600
	tokenLookups := 0
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		query := r.URL.Query()
		switch r.URL.Path {
		case "/api/status":
			_, _ = w.Write([]byte(`{"success":true,"data":{"quota_per_unit":1000}}`))
		case "/api/usage/token/":
			tokenLookups++
			if r.Header.Get("Authorization") != "Bearer sk-good" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			_, _ = w.Write([]byte(`{"code":true,"data":{"name":"cost key"}}`))
		case "/api/user/self":
			if r.Header.Get("Authorization") != "Bearer account-token" || r.Header.Get("New-Api-User") != "42" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			_, _ = w.Write([]byte(`{"success":true,"data":{"quota":3000}}`))
		case "/api/log/self/stat":
			if r.Header.Get("Authorization") != "Bearer account-token" || r.Header.Get("New-Api-User") != "42" {
				w.WriteHeader(http.StatusUnauthorized)
				_, _ = w.Write([]byte(`{"success":false,"message":"access token is invalid"}`))
				return
			}
			quota := 0
			if query.Get("token_name") == "cost key" {
				start, _ := strconv.ParseInt(query.Get("start_timestamp"), 10, 64)
				end, _ := strconv.ParseInt(query.Get("end_timestamp"), 10, 64)
				switch {
				case start == todayStart:
					quota = 3000
				case start == todayStart-86400 && end == todayStart-1:
					quota = 1000
				case start == todayStart-6*86400:
					quota = 9000
				}
			}
			_, _ = w.Write([]byte(`{"success":true,"data":{"quota":` + strconv.Itoa(quota) + `}}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer upstream.Close()
	upstreamCostTestChannel(t, db, upstream.URL, "sk-good")
	idParams := gin.Params{{Key: "id", Value: "7"}}
	save := func(body string) channelCostResponse {
		return callChannelCost(t, UpdateChannelUpstreamBilling, http.MethodPut, "/", idParams, body)
	}

	assert.Equal(t, "Enter your user ID on the upstream", save(`{"kind":"newapi","usd_rate":1}`).MessageKey)
	assert.Equal(t, "Enter the system access token of your upstream account", save(`{"kind":"newapi","usd_rate":1,"upstream_user_id":42}`).MessageKey)
	assert.Equal(t, "Upstream answered {{status}}: {{error}}", save(`{"kind":"newapi","usd_rate":1,"upstream_user_id":42,"access_token":"wrong"}`).MessageKey)
	saved := save(`{"kind":"newapi","usd_rate":2,"upstream_user_id":42,"access_token":"account-token"}`)
	require.True(t, saved.Success, saved.MessageKey)
	kept := save(`{"kind":"newapi","usd_rate":2,"upstream_user_id":42}`)
	require.True(t, kept.Success, "an empty token keeps the saved one")

	target := "/?today_start=" + strconv.FormatInt(todayStart, 10) + "&yesterday_start=" + strconv.FormatInt(todayStart-86400, 10) +
		"&week_start=" + strconv.FormatInt(todayStart-6*86400, 10)
	stats := callChannelCost(t, GetChannelCostStats, http.MethodGet, target, nil, "")
	require.True(t, stats.Success)
	var summary struct {
		Groups []channelCostGroup `json:"groups"`
	}
	require.NoError(t, common.Unmarshal(stats.Data, &summary))
	require.Len(t, summary.Groups, 1)
	require.Len(t, summary.Groups[0].Channels, 1)
	entry := summary.Groups[0].Channels[0]
	require.NotNil(t, entry.UpstreamBilling)
	assert.Equal(t, channelUpstreamBillingView{Kind: "newapi", UsdRate: 2, AuthMethod: "token"}, *entry.UpstreamBilling)
	require.NotNil(t, entry.NewAPILogin)
	assert.Equal(t, 42, entry.NewAPILogin.UpstreamUserId)
	assert.Empty(t, entry.NewAPILogin.SharedWith)
	assert.NotContains(t, string(stats.Data), "account-token")

	item := getUpstreamCosts(t, todayStart)
	require.Nil(t, item.Error)
	assert.InDelta(t, 3, item.Today.Usd, 1e-9)
	assert.InDelta(t, 3*2*common.QuotaPerUnit, item.Today.Quota, 1e-6)
	assert.InDelta(t, 1, item.Yesterday.Usd, 1e-9)
	assert.InDelta(t, 9, item.Week.Usd, 1e-9)
	getUpstreamCosts(t, todayStart)
	// new-api allows 20 token lookups per 20 minutes per IP; names are kept.
	assert.Equal(t, 1, tokenLookups)
	// 3 dollars left at about 3.84 a day lasts less than a day.
	require.Len(t, lastUpstreamAccounts, 1)
	assert.InDelta(t, 3, lastUpstreamAccounts[0].Balance, 1e-9)
	require.NotNil(t, lastUpstreamAccounts[0].DaysLeft)
	assert.Less(t, *lastUpstreamAccounts[0].DaysLeft, 1.0)
	assert.True(t, lastUpstreamAccounts[0].Low)

	// The token is only sent to the address it was entered for.
	require.NoError(t, db.Model(&model.Channel{}).Where("id = 7").Update("base_url", "https://elsewhere.example").Error)
	moved := getUpstreamCosts(t, todayStart)
	require.NotNil(t, moved.Error)
	assert.Equal(t, "The channel address changed. Enter the access token again.", moved.Error.Key)
	assert.Equal(t, "Enter the system access token of your upstream account", save(`{"kind":"newapi","usd_rate":2,"upstream_user_id":42}`).MessageKey)
}

func TestChannelUpstreamBillingSharesNewAPILoginByAddress(t *testing.T) {
	db := setupChannelCostTestDB(t)
	validToken := "account-token"
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/status":
			_, _ = w.Write([]byte(`{"success":true,"data":{"quota_per_unit":1000}}`))
		case "/api/usage/token/":
			name := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer sk-")
			_, _ = w.Write([]byte(`{"code":true,"data":{"name":"key ` + name + `"}}`))
		case "/api/user/self", "/api/log/self/stat":
			if r.Header.Get("Authorization") != "Bearer "+validToken || r.Header.Get("New-Api-User") != "42" {
				w.WriteHeader(http.StatusUnauthorized)
				_, _ = w.Write([]byte(`{"success":false,"message":"access token is invalid"}`))
				return
			}
			_, _ = w.Write([]byte(`{"success":true,"data":{"quota":1000}}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer upstream.Close()
	sameWithSlash := upstream.URL + "/"
	elsewhere := "https://elsewhere.example"
	require.NoError(t, db.Create(&[]model.Channel{
		{Id: 7, Name: "relay-a", Type: 1, Key: "sk-a", BaseURL: &upstream.URL, Group: "default", Status: 1},
		{Id: 8, Name: "relay-b", Type: 1, Key: "sk-b", BaseURL: &sameWithSlash, Group: "default", Status: 1},
		{Id: 9, Name: "other", Type: 1, Key: "sk-c", BaseURL: &elsewhere, Group: "default", Status: 1},
	}).Error)
	save := func(id, body string) channelCostResponse {
		return callChannelCost(t, UpdateChannelUpstreamBilling, http.MethodPut, "/", gin.Params{{Key: "id", Value: id}}, body)
	}
	todayStart := common.GetTimestamp() - 3600
	logins := func() map[int]*channelNewAPILoginView {
		target := "/?today_start=" + strconv.FormatInt(todayStart, 10) + "&yesterday_start=" + strconv.FormatInt(todayStart-86400, 10) +
			"&week_start=" + strconv.FormatInt(todayStart-6*86400, 10)
		response := callChannelCost(t, GetChannelCostStats, http.MethodGet, target, nil, "")
		require.True(t, response.Success)
		var stats channelCostStats
		require.NoError(t, common.Unmarshal(response.Data, &stats))
		byChannel := map[int]*channelNewAPILoginView{}
		for _, channel := range stats.Groups[0].Channels {
			byChannel[channel.Id] = channel.NewAPILogin
		}
		return byChannel
	}

	saved := save("7", `{"kind":"newapi","usd_rate":1,"upstream_user_id":42,"access_token":"account-token"}`)
	require.True(t, saved.Success, saved.MessageKey)
	offered := logins()
	assert.Equal(t, &channelNewAPILoginView{UpstreamUserId: 42, SharedWith: []channelCostChannelRef{{Id: 7, Name: "relay-a"}}}, offered[8],
		"a channel on the same address is offered the saved login")
	assert.Nil(t, offered[9], "a channel on another address is not")

	reused := save("8", `{"kind":"newapi","usd_rate":1,"upstream_user_id":42}`)
	require.True(t, reused.Success, reused.MessageKey)
	assert.Equal(t, "Enter the system access token of your upstream account",
		save("9", `{"kind":"newapi","usd_rate":1,"upstream_user_id":42}`).MessageKey, "a token is never reused on another address")

	validToken = "rotated-token"
	rotated := save("8", `{"kind":"newapi","usd_rate":1,"upstream_user_id":42,"access_token":"rotated-token"}`)
	require.True(t, rotated.Success, rotated.MessageKey)
	assert.Equal(t, []channelCostChannelRef{{Id: 8, Name: "relay-b"}}, logins()[7].SharedWith)

	target := "/?refresh=true&timezone=Asia/Shanghai&today_start=" + strconv.FormatInt(todayStart, 10) +
		"&yesterday_start=" + strconv.FormatInt(todayStart-86400, 10) + "&week_start=" + strconv.FormatInt(todayStart-6*86400, 10)
	publishUpstreamFixture(t, todayStart)
	response := callChannelCost(t, GetChannelUpstreamCosts, http.MethodGet, target, nil, "")
	require.True(t, response.Success)
	var report struct {
		Channels []upstreamCostTestItem    `json:"channels"`
		Accounts []upstreamAccountTestItem `json:"accounts"`
	}
	require.NoError(t, common.Unmarshal(response.Data, &report))
	require.Len(t, report.Channels, 2)
	for _, item := range report.Channels {
		assert.Nil(t, item.Error, "the rotated token reaches both channels")
	}
	require.Len(t, report.Accounts, 1)
	assert.Equal(t, []int{7, 8}, report.Accounts[0].ChannelIds)
}

func TestUpstreamBillingPasswordLogin(t *testing.T) {
	db := setupManageUserTestDB(t)
	require.NoError(t, db.AutoMigrate(&model.Channel{}, &model.ChannelUpstreamBilling{}, &model.UpstreamBillingAccount{}, &model.UpstreamBillingAccountChannel{}, &model.ChannelCostHourly{}, &model.ChannelCostSnapshot{}, &model.SystemTask{}, &model.SystemTaskLock{}))
	t.Setenv("CRYPTO_SECRET", "unit-test-upstream-bill-cipher-key")
	const password = "test-private-password"
	const loginID = "tester@example.test"
	var logins, redirects atomic.Int32
	trap := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { redirects.Add(1) }))
	defer trap.Close()
	rsaKey, err := rsa.GenerateKey(rand.Reader, 2048)
	require.NoError(t, err)
	keyDER, err := x509.MarshalPKIXPublicKey(&rsaKey.PublicKey)
	require.NoError(t, err)
	public := string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: keyDER}))
	var legacy atomic.Bool
	var ownedList atomic.Int32 // 1: same account label but foreign key; 2: name collision on page two
	var diagnosticQueries atomic.Int32
	loc, err := time.LoadLocation("Asia/Shanghai")
	require.NoError(t, err)
	now := time.Now().In(loc)
	midnight := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, loc)
	var liveQueries [3]atomic.Int32
	up := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		write := func(body string) { _, _ = w.Write([]byte(body)) }
		switch r.URL.Path {
		case "/api/user/login/encryption-key":
			body, err := common.Marshal(gin.H{"success": true, "data": gin.H{"kid": "fixture", "public_key": public}})
			assert.NoError(t, err)
			_, _ = w.Write(body)
		case "/api/status":
			write(`{"success":true,"data":{"quota_per_unit":1000,"password_login_encryption_enabled":true}}`)
		case "/api/user/login", "/api/v1/auth/login":
			logins.Add(1)
			var body map[string]string
			if !assert.NoError(t, common.DecodeJson(r.Body, &body)) {
				return
			}
			assert.Equal(t, http.MethodPost, r.Method)
			if r.URL.Path == "/api/user/login" {
				assert.Empty(t, body["password"])
				blob, err := base64.StdEncoding.DecodeString(body["password_encrypted"])
				if !assert.NoError(t, err) {
					return
				}
				plain, err := rsa.DecryptOAEP(sha256.New(), rand.Reader, rsaKey, blob, nil)
				if !assert.NoError(t, err) {
					return
				}
				assert.Equal(t, password, string(plain))
				assert.Equal(t, loginID, body["username"])
				if legacy.Load() {
					http.SetCookie(w, &http.Cookie{Name: "session", Value: "fixture-cookie", Path: "/", Secure: true, HttpOnly: true})
					write(`{"success":true,"data":{"id":42}}`)
				} else {
					write(`{"success":true,"data":{"user":{"id":42},"access_token":"fixture-new-jwt"}}`)
				}
			} else {
				assert.Equal(t, loginID, body["email"])
				switch body["password"] {
				case "redirect":
					http.Redirect(w, r, trap.URL, http.StatusTemporaryRedirect)
				case "mfa":
					write(`{"code":0,"data":{"requires_2fa":true,"temp_token":"secret-challenge"}}`)
				case password:
					write(`{"code":0,"data":{"user":{"id":43},"access_token":"fixture-sub-jwt"}}`)
				default:
					w.WriteHeader(401)
					write(body["password"])
				}
			}
		case "/api/usage/token/":
			assert.Equal(t, "Bearer sk-test-fixture-value-1234", r.Header.Get("Authorization"))
			write(`{"data":{"name":"cost key"}}`)
		case "/api/token/":
			assert.NotContains(t, r.URL.RawQuery, "test-fixture-value-1234")
			page := r.URL.Query().Get("p")
			if legacy.Load() {
				if page == "0" {
					write(`{"success":true,"data":[{"id":31,"user_id":42,"name":"cost key","key":"test-fixture-value-1234"}]}`)
				} else {
					write(`{"success":true,"data":[]}`)
				}
				return
			}
			switch ownedList.Load() {
			case 1:
				write(`{"success":true,"data":{"page":1,"total":1,"items":[{"id":31,"name":"cost key","key":"else**********9999"}]}}`)
			case 2:
				if page == "0" {
					write(`{"success":true,"data":{"page":1,"total":2,"items":[{"id":31,"name":"cost key","key":"test**********1234"}]}}`)
				} else {
					write(`{"success":true,"data":{"page":2,"total":2,"items":[{"id":32,"name":"cost key","key":"more**********keys"}]}}`)
				}
			default:
				write(`{"success":true,"data":{"page":1,"total":1,"items":[{"id":31,"name":"cost key","group":"paid","key":"test**********1234"}]}}`)
			}
		case "/api/user/self", "/api/log/self/stat":
			if legacy.Load() {
				cookie, err := r.Cookie("session")
				if !assert.NoError(t, err) {
					return
				}
				assert.Equal(t, "fixture-cookie", cookie.Value)
			} else {
				assert.Equal(t, "Bearer fixture-new-jwt", r.Header.Get("Authorization"))
			}
			assert.Equal(t, "42", r.Header.Get("New-Api-User"))
			if r.URL.Path == "/api/log/self/stat" {
				assert.Equal(t, "cost key", r.URL.Query().Get("token_name"))
			}
			write(`{"success":true,"data":{"quota":1500}}`)
		case "/api/user/self/groups":
			assert.Equal(t, "42", r.Header.Get("New-Api-User"))
			write(`{"success":true,"data":{"paid":{"ratio":0.32,"original_ratio":1},"auto":{"ratio":"auto"}}}`)
		case "/api/v1/keys":
			assert.Equal(t, "Bearer fixture-sub-jwt", r.Header.Get("Authorization"))
			write(`{"code":0,"data":{"items":[{"id":8,"key":"another-key","group_id":2},{"id":9,"key":"sk-test-fixture-value-1234","group_id":3,"group":{"id":3,"name":"paid","rate_multiplier":0.9}}],"pages":1}}`)
		case "/api/v1/groups/rates":
			assert.Equal(t, "Bearer fixture-sub-jwt", r.Header.Get("Authorization"))
			write(`{"code":0,"data":{"2":0.1,"3":0.32}}`)
		case "/api/v1/usage/stats":
			assert.Equal(t, "Bearer fixture-sub-jwt", r.Header.Get("Authorization"))
			assert.Equal(t, "9", r.URL.Query().Get("api_key_id"))
			query := r.URL.Query()
			switch query.Get("timezone") {
			case "UTC":
				diagnosticQueries.Add(1)
				assert.Equal(t, query.Get("start_date"), query.Get("end_date"))
			case "Asia/Shanghai":
				today := midnight.Format(time.DateOnly)
				yesterday := midnight.AddDate(0, 0, -1).Format(time.DateOnly)
				switch query.Get("start_date") {
				case today:
					assert.Equal(t, today, query.Get("end_date"))
					liveQueries[0].Add(1)
				case yesterday:
					assert.Equal(t, yesterday, query.Get("end_date"))
					liveQueries[1].Add(1)
				case midnight.AddDate(0, 0, -6).Format(time.DateOnly):
					assert.Equal(t, today, query.Get("end_date"))
					liveQueries[2].Add(1)
				default:
					t.Errorf("unexpected report window %s", query.Encode())
				}
			default:
				t.Errorf("unexpected report timezone %q", query.Get("timezone"))
			}
			write(`{"code":0,"data":{"total_actual_cost":2.75,"total_cost":10}}`)
		case "/api/v1/auth/me":
			assert.Equal(t, "Bearer fixture-sub-jwt", r.Header.Get("Authorization"))
			write(`{"code":0,"data":{"id":43,"balance":8}}`)
		default:
			w.WriteHeader(404)
		}
	}))
	defer up.Close()
	upstreamCostTestChannel(t, db, up.URL, "sk-test-fixture-value-1234")
	channel, err := model.GetChannelById(7, true)
	require.NoError(t, err)
	shared, err := service.GetHttpClientWithProxySettings("", channel.GetSetting())
	require.NoError(t, err)
	original := shared.Transport
	shared.Transport = up.Client().Transport
	defer func() { shared.Transport = original }()
	save := func(kind, user, pass string) channelCostResponse {
		body, err := common.Marshal(gin.H{"kind": kind, "usd_rate": 1, "auth_method": "password", "username": user, "password": pass})
		require.NoError(t, err)
		return callChannelCost(t, UpdateChannelUpstreamBilling, http.MethodPut, "/", gin.Params{{Key: "id", Value: "7"}}, string(body))
	}
	for _, tc := range []struct {
		kind   string
		legacy bool
		want   float64
		id     int
	}{{"newapi", false, 1.5, 42}, {"newapi", true, 1.5, 42}, {"sub2api", false, 2.75, 43}} {
		legacy.Store(tc.legacy)
		before := logins.Load()
		res := save(tc.kind, loginID, password)
		require.True(t, res.Success, res.MessageKey)
		require.True(t, save(tc.kind, "", "").Success)
		var stored model.ChannelUpstreamBilling
		require.NoError(t, db.First(&stored, "channel_id = ?", 7).Error)
		assert.NotContains(t, stored.AccessToken, password)
		assert.NotContains(t, stored.AccessToken, loginID)
		assert.Equal(t, tc.id, stored.UpstreamUserId)
		item := getUpstreamCosts(t, midnight.Unix())
		require.Nil(t, item.Error)
		assert.Equal(t, tc.want, item.Today.Usd)
		if tc.legacy {
			assert.Nil(t, item.GroupRate, "legacy data with no group keeps the bill")
		} else {
			require.NotNil(t, item.GroupRate)
			assert.Equal(t, "paid", item.GroupRate.Name)
			assert.Equal(t, 0.32, item.GroupRate.Ratio)
			assert.Equal(t, 0.32, item.GroupRate.CostRatio)
		}
		assert.Equal(t, before+1, logins.Load(), "one authenticated session for consecutive reads")
		if tc.kind == "newapi" && !tc.legacy {
			for _, mask := range []int32{1, 2} {
				ownedList.Store(mask)
				assert.False(t, save("newapi", "", "").Success, "must reject foreign or ambiguous token ownership")
				report := getUpstreamCosts(t, midnight.Unix())
				assert.NotNil(t, report.Error)
			}
			ownedList.Store(0)
		}
		if tc.kind == "sub2api" {
			assert.Positive(t, diagnosticQueries.Load())
			for i := range liveQueries {
				assert.EqualValues(t, 1, liveQueries[i].Load())
			}
			require.NoError(t, db.Model(&model.Channel{}).Where("id = ?", 7).Update("setting", `{"tls_insecure_skip_verify":true}`).Error)
			failed := save("sub2api", "", "")
			assert.False(t, failed.Success, "deny even with an authenticated session in cache")
			assert.Equal(t, "Upstream password login requires HTTPS and certificate verification.", failed.MessageKey)
			require.NoError(t, db.Model(&model.Channel{}).Where("id = ?", 7).Update("setting", `{}`).Error)
		}
	}
	snapshot, err := model.GetChannelUpstreamBillings()
	require.NoError(t, err)
	for _, bad := range []string{"redirect", "mfa", "test-wrong-sensitive"} {
		failed := save("sub2api", loginID, bad)
		assert.False(t, failed.Success)
		assert.Equal(t, "Upstream sign-in failed or requires interactive verification. Use the original billing method if needed.", failed.MessageKey)
	}
	assert.Zero(t, redirects.Load(), "a 307 must not forward the posted password")
	same, err := model.GetChannelUpstreamBillings()
	require.NoError(t, err)
	assert.Equal(t, snapshot, same)
	require.NoError(t, db.Model(&model.Channel{}).Where("id = ?", 7).Update("base_url", "http://upstream.example.test").Error)
	assert.False(t, save("sub2api", "", "").Success)
	assert.Equal(t, "Upstream password login requires HTTPS and certificate verification.", save("sub2api", loginID, password).MessageKey)
}
func TestSharedBillingAccountManagement(t *testing.T) {
	db := setupChannelCostTestDB(t)
	t.Setenv("CRYPTO_SECRET", "unit-test-shared-billing-encryption")
	upstreamCostTestChannel(t, db, "https://regional.example.test", "fixture-channel-key")
	require.NoError(t, db.Create(&model.ChannelUpstreamBilling{ChannelId: 7, Kind: model.UpstreamBillingSub2API, UsdRate: 2}).Error)
	panel := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var reply string
		switch r.URL.Path {
		case "/api/v1/auth/login":
			var user struct {
				Email string `json:"email"`
			}
			if err := common.DecodeJson(r.Body, &user); err != nil {
				http.Error(w, "invalid", 400)
				return
			}
			if user.Email == "second-user" {
				reply = `{"code":0,"data":{"user":{"id":43},"access_token":"secondary-fixture"}}`
			} else {
				reply = `{"code":0,"data":{"user":{"id":42},"access_token":"fixture-access"}}`
			}
		case "/api/v1/auth/me":
			if r.Header.Get("Authorization") == "Bearer secondary-fixture" {
				reply = `{"code":0,"data":{"id":43,"balance":8}}`
			} else {
				reply = `{"code":0,"data":{"id":42,"balance":17}}`
			}
		case "/api/v1/keys":
			reply = `{"code":0,"data":{"items":[{"id":17,"key":"fixture-channel-key"}],"pages":1}}`
		case "/api/v1/usage/stats":
			reply = `{"code":0,"data":{"total_actual_cost":4}}`
		default:
			t.Errorf("unexpected request path %q", r.URL.Path)
			http.NotFound(w, r)
			return
		}
		if r.URL.Path != "/api/v1/auth/login" {
			assert.Contains(t, []string{"Bearer fixture-access", "Bearer secondary-fixture"}, r.Header.Get("Authorization"))
		}
		_, _ = w.Write([]byte(reply))
	}))
	defer panel.Close()
	client, err := service.GetHttpClientWithProxy("")
	require.NoError(t, err)
	original := client.Transport
	client.Transport = panel.Client().Transport
	t.Cleanup(func() { client.Transport = original })
	request := sharedBillingAccountRequest{Name: "Shared", Kind: "sub2api", PanelURL: panel.URL + "/", UsdRate: 1, Username: "billing-user", Password: "fixture-password", ChannelIds: []int{}}
	submit := func(handler gin.HandlerFunc, method, id string) channelCostResponse {
		t.Helper()
		body, e := common.Marshal(request)
		require.NoError(t, e)
		return callChannelCost(t, handler, method, "/", gin.Params{{Key: "id", Value: id}}, string(body))
	}
	created := submit(CreateUpstreamBillingAccount, http.MethodPost, "")
	require.True(t, created.Success, created.MessageKey)
	var a model.UpstreamBillingAccount
	require.NoError(t, common.Unmarshal(created.Data, &a))
	require.NotEmpty(t, a.Id)
	assert.NotNil(t, a.ChannelIds)
	assert.Empty(t, a.ChannelIds)
	assert.Equal(t, panel.URL, a.PanelURL)
	request.ChannelIds = []int{7}
	request.Username = ""
	request.Password = ""
	request.Version = a.Version
	request.PanelURL = "https://different.example.test"
	refused := submit(UpdateUpstreamBillingAccount, http.MethodPut, a.Id)
	require.False(t, refused.Success)
	assert.Equal(t, service.ErrUpstreamPasswordCredentials.Key, refused.MessageKey)
	request.PanelURL = panel.URL
	attached := submit(UpdateUpstreamBillingAccount, http.MethodPut, a.Id)
	require.True(t, attached.Success, attached.MessageKey)
	require.NoError(t, db.Model(&model.Channel{}).Where("id = ?", 7).Update("group", "").Error)
	start := strconv.FormatInt(common.GetTimestamp()-60, 10)
	statsResponse := callChannelCost(t, GetChannelCostStats, http.MethodGet, "/?today_start="+start+"&yesterday_start="+start+"&week_start="+start, nil, "")
	require.True(t, statsResponse.Success)
	var stats channelCostStats
	require.NoError(t, common.Unmarshal(statsResponse.Data, &stats))
	require.Len(t, stats.Groups, 1)
	assert.Empty(t, stats.Groups[0].Name)
	require.Len(t, stats.Groups[0].Channels, 1)
	assert.Equal(t, a.Id, stats.Groups[0].Channels[0].UpstreamBilling.AccountId)
	stale := submit(UpdateUpstreamBillingAccount, http.MethodPut, a.Id)
	assert.Equal(t, model.ErrBillingAccountChanged.Key, stale.MessageKey)
	blocked := callChannelCost(t, UpdateChannelUpstreamBilling, http.MethodPut, "/", gin.Params{{Key: "id", Value: "7"}}, `{"kind":""}`)
	assert.False(t, blocked.Success)
	assert.Equal(t, model.ErrBillingAccountManagesChannel.Key, blocked.MessageKey)
	request.Username = "billing-user"
	request.Password = "fixture-password"
	request.ChannelIds = []int{}
	request.Version = 0
	request.Name = "Second label, same account"
	dupe := submit(CreateUpstreamBillingAccount, http.MethodPost, "")
	assert.Equal(t, model.ErrBillingIdentityInUse.Key, dupe.MessageKey)
	listed := callChannelCost(t, ListUpstreamBillingAccounts, http.MethodGet, "/", nil, "")
	require.True(t, listed.Success)
	var accounts []model.UpstreamBillingAccount
	require.NoError(t, common.Unmarshal(listed.Data, &accounts))
	require.Len(t, accounts, 1)
	assert.Equal(t, []int{7}, accounts[0].ChannelIds)
	var keys []map[string]any
	require.NoError(t, common.Unmarshal(listed.Data, &keys))
	require.Len(t, keys, 1)
	assert.Len(t, keys[0], 7)
	for _, key := range []string{"id", "name", "version", "panel_url", "usd_rate", "kind", "channel_ids"} {
		assert.Contains(t, keys[0], key)
	}
	request.Username = "second-user"
	request.Name = "Another login"
	request.ChannelIds = []int{7}
	second := submit(CreateUpstreamBillingAccount, http.MethodPost, "")
	require.True(t, second.Success, second.MessageKey)
	var other model.UpstreamBillingAccount
	require.NoError(t, common.Unmarshal(second.Data, &other))
	assert.NotEqual(t, a.Id, other.Id)
	wrongVersion := callChannelCost(t, DeleteUpstreamBillingAccount, http.MethodDelete, "/", gin.Params{{Key: "id", Value: a.Id}}, `{"version":1}`)
	require.False(t, wrongVersion.Success)
	deleted := callChannelCost(t, DeleteUpstreamBillingAccount, http.MethodDelete, "/", gin.Params{{Key: "id", Value: a.Id}}, `{"version":2}`)
	require.True(t, deleted.Success, deleted.MessageKey)
	bound, err := model.ChannelHasSharedBillingAccount(7)
	require.NoError(t, err)
	assert.True(t, bound, "deleting one account must preserve the other assignment")
	cleared := callChannelCost(t, DeleteUpstreamBillingAccount, http.MethodDelete, "/", gin.Params{{Key: "id", Value: other.Id}}, "")
	require.True(t, cleared.Success, cleared.MessageKey)
	bound, err = model.ChannelHasSharedBillingAccount(7)
	require.NoError(t, err)
	assert.False(t, bound)
	preserved, err := model.GetChannelUpstreamBillings()
	require.NoError(t, err)
	assert.Equal(t, 2., preserved[7].UsdRate)
}

// COST_MATRIX_DSN and COST_MATRIX_LOG_DSN, when set, name disposable
// databases. By default use independent local SQLite files.
func setupCostSnapshotDatabases(t *testing.T) {
	t.Helper()
	dir := t.TempDir()
	oldDB, oldLog := model.DB, model.LOG_DB
	mainType, logType := common.MainDatabaseType(), common.LogDatabaseType()
	path, master, redis, unit := common.SQLitePath, common.IsMasterNode, common.RedisEnabled, common.QuotaPerUnit
	common.IsMasterNode, common.RedisEnabled, common.QuotaPerUnit = true, false, 500000
	t.Cleanup(func() {
		if model.DB != oldDB {
			assert.NoError(t, model.CloseDB())
		}
		model.DB, model.LOG_DB = oldDB, oldLog
		common.SQLitePath, common.IsMasterNode, common.RedisEnabled, common.QuotaPerUnit = path, master, redis, unit
		common.SetDatabaseTypes(mainType, logType)
	})
	dsn, logDSN := os.Getenv("COST_MATRIX_DSN"), os.Getenv("COST_MATRIX_LOG_DSN")
	if dsn == "" {
		dsn = "local"
	}
	if logDSN == "" {
		logDSN = "local"
	}
	t.Setenv("SQL_DSN", dsn)
	t.Setenv("LOG_SQL_DSN", logDSN)
	common.SQLitePath = filepath.Join(dir, "main.db")
	require.NoError(t, model.InitDB())
	common.SQLitePath = filepath.Join(dir, "cost-log.db")
	require.NoError(t, model.InitLogDB())
	require.NotSame(t, model.DB, model.LOG_DB)
	t.Logf("cost data %s; usage logs %s", common.MainDatabaseType(), common.LogDatabaseType())
	var version string
	queryVersion := "SELECT version()"
	if common.UsingMainDatabase(common.DatabaseTypeSQLite) {
		queryVersion = "SELECT sqlite_version()"
	}
	require.NoError(t, model.DB.Raw(queryVersion).Scan(&version).Error)
	t.Logf("billing storage %s", version)
}

func TestChannelCostCollectionMatrix(t *testing.T) {
	setupCostSnapshotDatabases(t)
	var calls, rateReads atomic.Int32
	var fail, noRate atomic.Bool
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/sub2api/billing" {
			rateReads.Add(1)
			assert.Equal(t, "group", r.URL.Query().Get("include"))
			assert.Equal(t, "Bearer sk-fixture-local", r.Header.Get("Authorization"))
			if noRate.Load() {
				http.Error(w, "no rates", http.StatusNotFound)
				return
			}
			_, _ = w.Write([]byte(`{"object":"sub2api.key_billing","schema_version":1,"billing_scope":"token","group_name":"Pro","group_rate_multiplier":0.6,"user_rate_multiplier":0.2,"resolved_rate_multiplier":0.2,"peak_rate_enabled":true,"effective_rate_multiplier":0.4}`))
			return
		}
		calls.Add(1)
		if fail.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte(`{"error":{"message":"private-upstream-payload"}}`))
			return
		}
		if r.URL.Query().Get("timezone") != "Asia/Shanghai" {
			w.WriteHeader(400)
			return
		}
		_, _ = w.Write([]byte(`{"mode":"unrestricted","remaining":0.2,"daily_usage":[{"actual_cost":1}]}`))
	}))
	defer server.Close()
	trustCostTestPanel(t, server)
	upstreamCostTestChannel(t, model.DB, server.URL, "sk-fixture-local")
	require.NoError(t, model.DB.Create(&model.ChannelUpstreamBilling{ChannelId: 7, Kind: model.UpstreamBillingSub2API, UsdRate: .5}).Error)
	now := common.GetTimestamp()
	require.NoError(t, model.LOG_DB.Create(&[]model.Log{
		{ChannelId: 7, Group: "default", Type: model.LogTypeConsume, Quota: 750000, CreatedAt: now, Other: `{"group_ratio":0.5}`},
		{ChannelId: 7, Group: "default", Type: model.LogTypeRefund, Quota: 50000, CreatedAt: now, Other: `{"group_ratio":0.5}`},
	}).Error)
	// Even older clients asking for refresh=true cannot trigger a fetch.
	const query = "/?refresh=true"
	empty := callChannelCost(t, GetChannelUpstreamCosts, http.MethodGet, query, nil, "")
	require.True(t, empty.Success, empty.MessageKey)
	assert.Zero(t, calls.Load())
	handler := channelCostSnapshotHandler{}
	require.True(t, handler.Enabled())
	require.Equal(t, 5*time.Minute, handler.Interval())
	task, created, err := service.EnqueueSystemTask(handler.Type(), nil)
	require.NoError(t, err)
	require.True(t, created)
	_, created, err = service.EnqueueSystemTask(handler.Type(), nil)
	require.NoError(t, err)
	assert.False(t, created)
	claimed, ok, err := model.ClaimSystemTask(task.ID, handler.Type(), "collector", now+120)
	require.NoError(t, err)
	require.True(t, ok)
	handler.Run(t.Context(), claimed, "collector")
	completed, err := model.GetSystemTaskByTaskID(task.TaskID)
	require.NoError(t, err)
	require.Equal(t, model.SystemTaskStatusSucceeded, completed.Status, completed.Error)
	require.EqualValues(t, 3, calls.Load())
	first, err := model.LatestChannelCostSnapshot(t.Context(), false)
	require.NoError(t, err)
	require.NotNil(t, first)
	assert.EqualValues(t, 700000, first.TodayUsed)
	assert.Equal(t, 250000., first.TodayCost)
	assert.Equal(t, 1, first.LowCount)
	for _, endpoint := range []gin.HandlerFunc{GetChannelCostStats, GetChannelUpstreamCosts} {
		res := callChannelCost(t, endpoint, http.MethodGet, query, nil, "")
		require.True(t, res.Success, res.MessageKey)
		assert.Contains(t, string(res.Data), `"balance":0.2`)
		assert.Contains(t, string(res.Data), `"group_rate":{"name":"Pro","ratio":0.2,"usd_rate":0.5,"cost_ratio":0.1}`)
		assert.NotContains(t, string(res.Data), "sk-fixture-local")
	}
	count := callChannelCost(t, GetChannelUpstreamCosts, http.MethodGet, "/?summary=true", nil, "")
	assert.JSONEq(t, `{"low_count":1}`, string(count.Data))
	assert.EqualValues(t, 3, calls.Load(), "browser reads must not contact any upstream")
	assert.EqualValues(t, 1, rateReads.Load(), "one billing rate lookup per collection, never per time range or browser read")
	fail.Store(true)
	counts, err := collectChannelCosts(t.Context())
	require.NoError(t, err)
	assert.Equal(t, 1, counts["failed_accounts"])
	latest, err := model.LatestChannelCostSnapshot(t.Context(), false)
	require.NoError(t, err)
	assert.NotContains(t, string(latest.Payload), "private-upstream-payload")
	data, err := decodeCostSnapshot(latest)
	require.NoError(t, err)
	require.NotNil(t, data.Snapshot)
	require.Len(t, data.Snapshot.Runs, 2)
	require.Len(t, data.Upstream.Accounts, 1)
	stale := data.Upstream.Accounts[0]
	require.NotNil(t, stale.Error)
	assert.Equal(t, first.StartedAt, stale.LastSuccess)
	assert.Equal(t, .2, stale.Balance)
	assert.True(t, stale.Low)
	assert.Equal(t, 700000., latest.TodayCost, "estimate from net usage, never a zero/old charge")
	assert.True(t, latest.Estimated)
	var old model.ChannelCostSnapshot
	require.NoError(t, model.DB.First(&old, first.ID).Error)
	assert.Empty(t, old.Payload, "keep numeric history only")
	assert.Equal(t, first.TodayCost, old.TodayCost)
	fail.Store(false)
	noRate.Store(true)
	_, err = collectChannelCosts(t.Context())
	require.NoError(t, err)
	recovered, err := model.LatestChannelCostSnapshot(t.Context(), false)
	require.NoError(t, err)
	assert.False(t, recovered.Estimated)
	assert.Equal(t, 250000., recovered.TodayCost)
	assert.NotContains(t, string(recovered.Payload), `"group_rate"`, "an unsupported optional endpoint must not invalidate a verified charge or retain a stale rate")
	require.NoError(t, model.PublishChannelCostSnapshot(t.Context(), &model.ChannelCostSnapshot{StartedAt: now - 100, Payload: []byte("old")}))
	head, err := model.LatestChannelCostSnapshot(t.Context(), false)
	require.NoError(t, err)
	assert.Equal(t, recovered.ID, head.ID, "late completions cannot replace a newer result")
}

func TestChannelCostTrendsKeepUnknownHoursAndUseSameTimeComparisons(t *testing.T) {
	day := costRangesAt(1803988800).TodayStart
	r := costRangesAt(day + 3*3600 + 900)
	require.EqualValues(t, day, r.TodayStart)
	assert.EqualValues(t, 0, (day+28800)%86400)
	assert.EqualValues(t, day-86400, costRangesAt(day-1).TodayStart)
	catalog := costCatalog{channels: []model.Channel{{Id: 1}}, billings: map[int]model.ChannelUpstreamBilling{1: {ChannelId: 1}}}
	series, prior := costTrends(r, catalog, nil, []model.ChannelCostSnapshot{
		{StartedAt: r.Now - 7*86400, WeekUsed: 100, WeekCost: 50},
		{StartedAt: r.Now - 86400, TodayUsed: 20, TodayCost: 10, YesterdayUsed: 40, YesterdayCost: 28},
		{StartedAt: day + 3550, TodayCost: 6},
		{StartedAt: day + 10860, TodayCost: 16},
	}, model.ChannelCostSnapshot{StartedAt: r.Now, TodayCost: 21, YesterdayCost: 44, WeekCost: 200})
	today := series["today"]
	require.Len(t, today, 4)
	assert.Equal(t, new(6.), today[0].Cost)
	assert.Nil(t, today[1].Cost)
	assert.Nil(t, today[2].Cost)
	assert.Equal(t, new(16.), today[2].CumulativeCost)
	assert.Equal(t, new(5.), today[3].Cost)
	assert.Equal(t, 10., prior["today"].Cost)
	assert.Equal(t, 28., prior["yesterday"].Cost)
	assert.Equal(t, 50., prior["week"].Cost)
	require.Len(t, series["week"], 7)
	assert.Equal(t, new(44.), series["week"][5].Cost)
	assert.Equal(t, new(200.), series["week"][6].CumulativeCost)
}

func trustCostTestPanel(t *testing.T, server *httptest.Server) {
	t.Helper()
	client, err := service.GetHttpClientWithProxy("")
	require.NoError(t, err)
	original := client.Transport
	client.Transport = server.Client().Transport
	t.Cleanup(func() { client.Transport = original })
}

// The two channel keys belong to one account. Its negotiated price must win
// over the public group ratio and neither key may be sent to an account URL.
func TestChannelUpstreamGroupRateNewAPI(t *testing.T) {
	setupCostSnapshotDatabases(t)
	groups, special, usable := ratio_setting.GroupRatio2JSONString(), ratio_setting.GroupGroupRatio2JSONString(), setting.UserUsableGroups2JSONString()
	t.Cleanup(func() {
		require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(groups))
		require.NoError(t, ratio_setting.UpdateGroupGroupRatioByJSONString(special))
		require.NoError(t, setting.UpdateUserUsableGroupsByJSONString(usable))
	})
	require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(`{"vip":0.8,"Pro":1.5}`))
	require.NoError(t, ratio_setting.UpdateGroupGroupRatioByJSONString(`{"vip":{"Pro":0.5}}`))
	require.NoError(t, setting.UpdateUserUsableGroupsByJSONString(`{"vip":"VIP","Pro":"Pro"}`))

	user := model.User{Id: 57, Username: "panel", Status: common.UserStatusEnabled, Role: common.RoleCommonUser, Group: "vip", Quota: 2000000, AffCode: "panel"}
	require.NoError(t, model.DB.Create(&user).Error)
	pat, _ := createScopedAccessToken(t, user.Id, 0, "profile:read", "usage:read", "api_key:read")
	var keyLists, groupLists atomic.Int32
	api := gin.New()
	api.GET("/api/usage/token/", middleware.TokenAuthReadOnly(), GetTokenUsage)
	api.GET("/api/user/self", middleware.UserAuth(), GetSelf)
	api.GET("/api/token/", middleware.UserAuth(), func(c *gin.Context) { keyLists.Add(1); GetAllTokens(c) })
	api.GET("/api/user/self/groups", middleware.UserAuth(), func(c *gin.Context) { groupLists.Add(1); GetUserGroups(c) })
	api.GET("/api/log/self/stat", middleware.UserAuth(), GetLogsSelfStat)
	api.GET("/api/status", GetStatus)
	server := httptest.NewTLSServer(api)
	defer server.Close()
	trustCostTestPanel(t, server)
	now := common.GetTimestamp()
	for i, group := range []string{"Pro", "", "auto"} {
		key := model.Token{UserId: user.Id, Name: "key" + strconv.Itoa(i), Key: "fixturekeyforchannel0000" + strconv.Itoa(i), Group: group, Status: common.TokenStatusEnabled, ExpiredTime: -1, UnlimitedQuota: true}
		require.NoError(t, model.DB.Create(&key).Error)
		require.NoError(t, model.DB.Create(&model.Channel{Id: 80 + i, Name: key.Name, BaseURL: &server.URL, Type: 1, Group: "default", Key: "sk-" + key.Key, Status: 1}).Error)
		require.NoError(t, model.DB.Create(&model.ChannelUpstreamBilling{ChannelId: 80 + i, Kind: "newapi", BaseURL: server.URL, UpstreamUserId: user.Id, UsdRate: 0.2, AccessToken: pat}).Error)
		require.NoError(t, model.LOG_DB.Create(&model.Log{UserId: user.Id, TokenId: key.Id, TokenName: key.Name, Type: model.LogTypeConsume, CreatedAt: now - 30, Quota: 500000}).Error)
	}
	read := func() []channelUpstreamCostItem {
		publishUpstreamFixture(t, now-3600)
		resp := callChannelCost(t, GetChannelUpstreamCosts, http.MethodGet, "/", nil, "")
		require.True(t, resp.Success)
		assert.NotContains(t, string(resp.Data), pat)
		assert.NotContains(t, string(resp.Data), "fixturekey")
		var report channelCostReport
		require.NoError(t, common.Unmarshal(resp.Data, &report))
		require.Len(t, report.Channels, 3)
		for _, item := range report.Channels {
			require.Nil(t, item.Error)
			assert.Equal(t, 100000., item.Today.Quota, "group metadata must not scale a verified charge")
		}
		return report.Channels
	}
	first := read()
	assert.Equal(t, &channelCostGroupRate{Name: "Pro", Ratio: 0.5, UsdRate: 0.2, CostRatio: 0.1}, first[0].GroupRate)
	assert.Equal(t, &channelCostGroupRate{Name: "vip", Ratio: 0.8, UsdRate: 0.2, CostRatio: 0.16}, first[1].GroupRate)
	assert.Nil(t, first[2].GroupRate, "auto routing has no fixed price")
	assert.EqualValues(t, 1, keyLists.Load())
	assert.EqualValues(t, 1, groupLists.Load())
	require.NoError(t, ratio_setting.UpdateGroupGroupRatioByJSONString(`{"vip":{"Pro":0}}`))
	next := read()
	assert.Equal(t, &channelCostGroupRate{Name: "Pro", Ratio: 0, UsdRate: 0.2, CostRatio: 0}, next[0].GroupRate, "refresh changed group prices, including free groups")
	limited, _ := createScopedAccessToken(t, user.Id, 0, "profile:read", "usage:read")
	require.NoError(t, model.DB.Model(&model.ChannelUpstreamBilling{}).Where("channel_id = ?", 80).Update("access_token", limited).Error)
	limitedReport := read()
	assert.Nil(t, limitedReport[0].GroupRate, "a token lacking key read permission must not borrow a different token's cached data")
	require.NotNil(t, limitedReport[1].GroupRate)
}
