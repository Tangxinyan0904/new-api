package router

import (
	"go/ast"
	"go/parser"
	"go/token"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/service/authz"
	"github.com/QuantumNous/new-api/setting"
	"github.com/QuantumNous/new-api/setting/ratio_setting"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// accessTokenExemptRoutes are /api and /pg routes that never reach dashboard
// authentication, so a personal access token has no rule to satisfy there.
var accessTokenExemptRoutes = []string{
	// Anonymous pages and setup.
	"GET /api/setup",
	"POST /api/setup",
	"GET /api/status",
	"GET /api/uptime/status",
	"GET /api/notice",
	"GET /api/user-agreement",
	"GET /api/privacy-policy",
	"GET /api/about",
	"GET /api/home_page_content",
	"GET /api/ratio_config",
	"GET /api/user/groups",
	"GET /api/user/invitation",
	"POST /api/user/invitation",
	"GET /api/geoip/status",
	"GET /api/channel-monitor/public-summary",
	"GET /pg/image-studio/capabilities",
	"GET /pg/video-studio/capabilities",

	// Anonymous account entry points.
	"GET /api/verification",
	"GET /api/reset_password",
	"POST /api/user/reset",
	"POST /api/user/register",
	"GET /api/user/login/encryption-key",
	"POST /api/user/login",
	"POST /api/user/login/2fa",
	"POST /api/user/login/verify",
	"POST /api/user/login/passkey/begin",
	"POST /api/user/login/passkey/finish",
	"POST /api/user/passkey/login/begin",
	"POST /api/user/passkey/login/finish",
	"GET /api/oauth/wechat",
	"GET /api/oauth/telegram/login",
	"GET /api/oauth/telegram/bind/:flow_token",

	// Browser session cookie endpoints.
	"POST /api/user/auth/refresh",
	"POST /api/user/auth/logout",

	// Payment callbacks.
	"POST /api/stripe/webhook",
	"POST /api/creem/webhook",
	"POST /api/waffo/webhook",
	"POST /api/waffo-pancake/webhook/:env",
	"GET /api/user/epay/notify",
	"POST /api/user/epay/notify",
	"GET /api/subscription/epay/notify",
	"POST /api/subscription/epay/notify",
	"GET /api/subscription/epay/return",
	"POST /api/subscription/epay/return",

	// API key authentication (TokenAuthReadOnly).
	"GET /api/usage/token/",
	"GET /api/log/token",
}

func TestHappyWanUploadLimitsArePublicCrossOrigin(t *testing.T) {
	engine := newAccessTokenScopeTestEngine(t)
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/pg/video-studio/capabilities", nil)
	req.Header.Set("Origin", "https://client.example")
	engine.ServeHTTP(rec, req)
	require.Equal(t, http.StatusOK, rec.Code)
	assert.Equal(t, "*", rec.Header().Get("Access-Control-Allow-Origin"))
	assert.Contains(t, rec.Header().Get("Cache-Control"), "no-store")
	var response struct {
		Data struct {
			Limits   map[string]int `json:"happywan_upload"`
			H3Limits map[string]int `json:"h3_upload"`
		}
	}
	require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &response))
	assert.Equal(t, middleware.TaskPluginUploadLimits(), response.Data.Limits)
	assert.Equal(t, middleware.TaskPluginUploadLimits(), response.Data.H3Limits)
}

func TestImageStudioCapabilityIsPublicAndNotCached(t *testing.T) {
	engine := newAccessTokenScopeTestEngine(t)
	rec := httptest.NewRecorder()
	engine.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/pg/image-studio/capabilities", nil))
	require.Equal(t, http.StatusOK, rec.Code)
	assert.Contains(t, rec.Header().Get("Cache-Control"), "no-store")
	var response struct {
		Data struct {
			Protocol     string
			Confirmation string
		}
	}
	require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &response))
	assert.Equal(t, "image-studio-route-v1", response.Data.Protocol)
	assert.Empty(t, response.Data.Confirmation)
}

// accessTokenHelperRoutes are declared through handlePermissionRoute outside
// channelPermissionRoutes.
var accessTokenHelperRoutes = map[string]authz.Permission{
	"GET /api/task_plugin_options":          authz.TaskPluginBind,
	"GET /api/audit":                        authz.AuditRead,
	"GET /api/channel-cost/accounts":        authz.ChannelCostRead,
	"POST /api/channel-cost/accounts":       authz.ChannelCostWrite,
	"PUT /api/channel-cost/accounts/:id":    authz.ChannelCostWrite,
	"DELETE /api/channel-cost/accounts/:id": authz.ChannelCostWrite,
}

func newAccessTokenScopeTestEngine(t *testing.T) *gin.Engine {
	t.Helper()
	gin.SetMode(gin.TestMode)
	engine := gin.New()
	// A permission route that is also in the static table panics here.
	require.NotPanics(t, func() {
		SetApiRouter(engine)
		SetDashboardRouter(engine)
		SetRelayRouter(engine)
		SetTaskPluginProtocolRouter(engine)
		SetVideoRouter(engine)
		SetTaskRouter(engine)
	})
	return engine
}

func TestAccessTokenRouteRulesCoverEveryDashboardRoute(t *testing.T) {
	engine := newAccessTokenScopeTestEngine(t)
	exempt := map[string]bool{}
	for _, key := range accessTokenExemptRoutes {
		exempt[key] = true
	}
	registered := map[string]bool{}
	panel := map[string]bool{}
	for _, route := range engine.Routes() {
		if !strings.HasPrefix(route.Path, "/api/") && !strings.HasPrefix(route.Path, "/pg/") {
			continue
		}
		key := route.Method + " " + route.Path
		registered[key] = true
		if !exempt[key] {
			panel[key] = true
		}
	}
	for _, key := range accessTokenExemptRoutes {
		assert.True(t, registered[key], "exempt route %s is no longer registered", key)
	}

	declared := map[string]int{}
	for _, key := range middleware.AccessTokenRouteRuleKeys() {
		declared[key]++
	}
	for key := range panel {
		assert.Equal(t, 1, declared[key], "panel route %s must be declared exactly once", key)
	}
	for key := range declared {
		assert.True(t, panel[key], "declared route %s is not a registered panel route", key)
	}

	permissionRoutes := map[string]authz.Permission{}
	for _, route := range channelPermissionRoutes {
		permissionRoutes[route.method+" "+joinPaths("/api/channel", route.path)] = route.permission
	}
	for key, permission := range accessTokenHelperRoutes {
		permissionRoutes[key] = permission
	}
	for key, permission := range permissionRoutes {
		rule, ok := middleware.AccessTokenRouteRule(key)
		require.True(t, ok, key)
		assert.Equal(t, "scope", rule.Kind(), key)
		assert.Equal(t, service.AccessTokenScopeOf(permission), rule.Scope(), key)
	}
}

func TestGroupPickerStatusUsesOnlySelectablePublicGroupsAndDisplayedMetrics(t *testing.T) {
	setupRelayRouterTestDB(t)
	require.NoError(t, model.DB.AutoMigrate(&model.Option{}, &model.UserAccessToken{}, &model.AuditLog{}, &model.UserSession{}, &model.ChannelStatusMonitor{}, &model.Log{}))
	service.InvalidateChannelStatusSnapshot()
	usable, ratios := setting.UserUsableGroups2JSONString(), ratio_setting.GroupRatio2JSONString()
	special := ratio_setting.GetGroupRatioSetting().GroupSpecialUsableGroup
	original := special.ReadAll()
	t.Cleanup(func() {
		service.InvalidateChannelStatusSnapshot()
		special.Clear()
		special.AddAll(original)
		require.NoError(t, setting.UpdateUserUsableGroupsByJSONString(usable))
		require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(ratios))
	})
	require.NoError(t, setting.UpdateUserUsableGroupsByJSONString(`{"auto":"","idle":"","hidden":"","removed":"","unpriced":""}`))
	require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(`{"auto":1,"idle":1,"hidden":1,"removed":1,"codex-pro":0.13}`))
	special.Set("partner", map[string]string{"-:removed": "", "+:codex-pro": "Coding"})
	for _, name := range []string{"codex-pro", "idle", "hidden", "removed", "unpriced", "auto"} {
		require.NoError(t, model.SaveChannelStatusMonitor(&model.ChannelStatusMonitor{
			Group: name, PublicName: "Shared alias", PublicEnabled: name != "hidden",
			CacheHitThreshold: 1, CacheCompensation: 5, CacheDisplayCap: new(87.5),
			FirstTokenCompensationMs: 450, FirstTokenFloorMs: 900,
		}))
	}
	now := common.GetTimestamp()
	require.NoError(t, model.LOG_DB.Create(&[]model.Log{
		{Group: "codex-pro", ModelName: "gpt-test", Type: model.LogTypeConsume, CreatedAt: now - 20, IsStream: true, PromptTokens: 1000, Other: `{"frt":1250,"cache_tokens":850}`},
		{Group: "codex-pro", ModelName: "gpt-test", Type: model.LogTypeError, CreatedAt: now - 10, Other: `{"status_code":503}`},
	}).Error)
	engine := gin.New()
	SetApiRouter(engine)
	user := model.User{Username: "picker-user", AffCode: "picker", Role: common.RoleCommonUser, AuthVersion: 1, Status: common.UserStatusEnabled, Group: "partner"}
	require.NoError(t, model.DB.Create(&user).Error)
	session, err := service.CreateLoginSession(user.Id, "password", "127.0.0.1", "picker-test")
	require.NoError(t, err)
	send := func(key string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, "/api/user/self/groups/status?user_group=removed&group=hidden", nil)
		if key != "" {
			req.Header.Set("Authorization", "Bearer "+key)
		}
		rec := httptest.NewRecorder()
		engine.ServeHTTP(rec, req)
		return rec
	}
	require.Equal(t, http.StatusUnauthorized, send("").Code)
	for _, tc := range []struct {
		scope string
		want  int
	}{{"wallet:read", http.StatusForbidden}, {"profile:read", http.StatusOK}} {
		suffix, err := common.GenerateRandomCharsKey(43)
		require.NoError(t, err)
		raw := model.AccessTokenPrefix + suffix
		token := model.UserAccessToken{Name: tc.scope, TokenHash: model.AccessTokenFingerprint(raw), TokenHint: model.AccessTokenHint(raw)}
		require.NoError(t, token.SetScopes([]string{tc.scope}))
		require.NoError(t, model.CreateUserAccessToken(user.Id, &token, service.AccessTokenMaxPerUser))
		assert.Equal(t, tc.want, send(raw).Code)
	}
	rec := send(session.AccessToken)
	require.Equal(t, http.StatusOK, rec.Code)
	assert.Contains(t, rec.Header().Get("Cache-Control"), "no-store")
	var result struct {
		Success bool
		Data    struct {
			BucketSeconds int `json:"bucket_seconds"`
			Items         []struct {
				Group       string
				Status      string
				SuccessRate *float64 `json:"success_rate"`
				First       *float64 `json:"display_first_token_ms"`
				Cache       *float64 `json:"cache_display_rate"`
				Timeline    []*float64
			}
		}
	}
	require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &result))
	require.True(t, result.Success, rec.Body.String())
	require.Equal(t, 300, result.Data.BucketSeconds)
	require.Len(t, result.Data.Items, 2)
	active, idle := result.Data.Items[0], result.Data.Items[1]
	assert.Equal(t, "codex-pro", active.Group)
	assert.Equal(t, service.ChannelStatusDegraded, active.Status)
	assert.Equal(t, new(50.0), active.SuccessRate)
	assert.Equal(t, new(87.5), active.Cache)
	assert.Equal(t, new(900.0), active.First)
	require.Len(t, active.Timeline, 12)
	assert.Nil(t, active.Timeline[0])
	assert.Equal(t, new(50.0), active.Timeline[11])
	assert.Equal(t, "idle", idle.Group)
	assert.Equal(t, service.ChannelStatusUnknown, idle.Status)
	assert.Nil(t, idle.SuccessRate)
	assert.Nil(t, idle.First)
	assert.Nil(t, idle.Cache)
	for _, field := range []string{"Shared alias", "gpt-test", "cache_hit_rate", "cache_read_tokens", "cache_input_tokens", "average_first_token_ms", "compensation", "display_cap", "first_token_floor"} {
		assert.NotContains(t, rec.Body.String(), field)
	}

	// A warm snapshot must not retain access when available groups change.
	special.Set("partner", map[string]string{"-:removed": "", "-:idle": ""})
	rec = send(session.AccessToken)
	require.Equal(t, http.StatusOK, rec.Code)
	require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &result))
	require.True(t, result.Success)
	assert.NotNil(t, result.Data.Items)
	assert.Empty(t, result.Data.Items)
}

func TestReviewRoutesRequireRootSession(t *testing.T) {
	setupRelayRouterTestDB(t)
	require.NoError(t, model.DB.AutoMigrate(&model.Option{}, &model.UserSession{}, &model.UserAccessToken{}, &model.AuditLog{}))
	engine := gin.New()
	SetApiRouter(engine)
	accounts := []model.User{
		{Username: "review-member", AffCode: "member", Role: common.RoleCommonUser},
		{Username: "review-admin", AffCode: "admin", Role: common.RoleAdminUser},
		{Username: "review-root", AffCode: "root", Role: common.RoleRootUser},
	}
	sessions := map[int]string{}
	for i := range accounts {
		u := &accounts[i]
		u.Status, u.Group, u.AuthVersion = common.UserStatusEnabled, "default", 1
		require.NoError(t, model.DB.Create(u).Error)
		login, err := service.CreateLoginSession(u.Id, "password", "127.0.0.1", "review-qa")
		require.NoError(t, err)
		sessions[u.Role] = login.AccessToken
	}
	suffix, err := common.GenerateRandomCharsKey(43)
	require.NoError(t, err)
	raw := model.AccessTokenPrefix + suffix
	token := model.UserAccessToken{Name: "console", TokenHash: model.AccessTokenFingerprint(raw), TokenHint: model.AccessTokenHint(raw)}
	require.NoError(t, token.SetScopes([]string{"option:read", "option:write", "log:read"}))
	require.NoError(t, model.CreateUserAccessToken(accounts[2].Id, &token, service.AccessTokenMaxPerUser))
	for _, route := range []string{"GET /settings", "PUT /settings", "POST /models", "GET /storage", "POST /storage/clear", "GET /requests/test", "GET /requests/test/body", "GET /requests/test/archive", "GET /requests/test/response", "GET /requests/test/response/body", "GET /requests/test/files/0"} {
		method, path, _ := strings.Cut(route, " ")
		for _, tc := range []struct {
			key    string
			status int
		}{
			{"", http.StatusUnauthorized},
			{sessions[common.RoleCommonUser], http.StatusForbidden},
			{sessions[common.RoleAdminUser], http.StatusForbidden},
			{raw, http.StatusForbidden},
		} {
			req := httptest.NewRequest(method, "/api/content-review"+path, nil)
			if tc.key != "" {
				req.Header.Set("Authorization", "Bearer "+tc.key)
			}
			rec := httptest.NewRecorder()
			engine.ServeHTTP(rec, req)
			assert.Equal(t, tc.status, rec.Code, route)
			assert.NotContains(t, rec.Body.String(), "retention_days")
		}
	}
	req := httptest.NewRequest(http.MethodGet, "/api/content-review/settings", nil)
	req.Header.Set("Authorization", "Bearer "+sessions[common.RoleRootUser])
	rec := httptest.NewRecorder()
	engine.ServeHTTP(rec, req)
	require.Equal(t, http.StatusOK, rec.Code)
	assert.Contains(t, rec.Header().Get("Cache-Control"), "no-store")
	assert.Contains(t, rec.Body.String(), "retention_days")
	assert.NotContains(t, rec.Body.String(), "key_ciphertext")
	assert.NotContains(t, rec.Body.String(), "archive_id")

	req = httptest.NewRequest(http.MethodPost, "/api/content-review/storage/clear", strings.NewReader(`{"confirmed":false}`))
	req.Header.Set("Authorization", "Bearer "+sessions[common.RoleRootUser])
	rec = httptest.NewRecorder()
	engine.ServeHTTP(rec, req)
	assert.Contains(t, rec.Body.String(), "Invalid parameters")
	assert.NotContains(t, rec.Body.String(), "task_id")
}

func TestDashboardPerfMetricsRequiresAdminReadAccess(t *testing.T) {
	setupRelayRouterTestDB(t)
	require.NoError(t, model.DB.AutoMigrate(&model.UserAccessToken{}, &model.AuditLog{}, &model.PerfMetric{}))
	engine := gin.New()
	SetApiRouter(engine)
	for _, tc := range []struct {
		name, scope string
		role, want  int
	}{
		{"guest", "", 0, http.StatusUnauthorized},
		{"member", "log:read", common.RoleCommonUser, http.StatusForbidden},
		{"admin-profile", "profile:read", common.RoleAdminUser, http.StatusForbidden},
		{"admin-log", "log:read", common.RoleAdminUser, http.StatusOK},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/api/data/perf-metrics/summary", nil)
			if tc.role != 0 {
				user := model.User{Username: tc.name, AffCode: tc.name, Role: tc.role, Group: "default", Status: common.UserStatusEnabled}
				require.NoError(t, model.DB.Create(&user).Error)
				suffix, err := common.GenerateRandomCharsKey(43)
				require.NoError(t, err)
				raw := model.AccessTokenPrefix + suffix
				token := model.UserAccessToken{Name: tc.name, TokenHash: model.AccessTokenFingerprint(raw), TokenHint: model.AccessTokenHint(raw)}
				require.NoError(t, token.SetScopes([]string{tc.scope}))
				require.NoError(t, model.CreateUserAccessToken(user.Id, &token, service.AccessTokenMaxPerUser))
				req.Header.Set("Authorization", "Bearer "+raw)
			}
			recorder := httptest.NewRecorder()
			engine.ServeHTTP(recorder, req)
			assert.Equal(t, tc.want, recorder.Code)
			assert.Contains(t, recorder.Header().Get("Cache-Control"), "no-store")
		})
	}
}

func TestCashbackRequiresOwnerAndWriteAccessAndCannotBeReplayed(t *testing.T) {
	setupRelayRouterTestDB(t)
	require.NoError(t, model.DB.AutoMigrate(&model.Option{}, &model.UserAccessToken{}, &model.AuditLog{}, &model.CasbinRule{}, &model.UsageCashbackDay{}, &model.UserSession{}, &model.ActivityRewardAccount{}, &model.ActivityRewardRecord{}))
	engine := gin.New()
	SetApiRouter(engine)
	owner := model.User{Username: "cash-owner", AffCode: "cash-owner", Role: common.RoleCommonUser, AuthVersion: 1, Quota: 20, Status: common.UserStatusEnabled, Group: "default"}
	other := model.User{Username: "cash-other", AffCode: "cash-other", Role: common.RoleCommonUser, AuthVersion: 1, Quota: 30, Status: common.UserStatusEnabled, Group: "default"}
	require.NoError(t, model.DB.Create(&owner).Error)
	require.NoError(t, model.DB.Create(&other).Error)
	suffix, err := common.GenerateRandomCharsKey(43)
	require.NoError(t, err)
	readKey := model.AccessTokenPrefix + suffix
	token := model.UserAccessToken{Name: "wallet export", TokenHash: model.AccessTokenFingerprint(readKey), TokenHint: model.AccessTokenHint(readKey)}
	require.NoError(t, token.SetScopes([]string{"wallet:read"}))
	require.NoError(t, model.CreateUserAccessToken(owner.Id, &token, service.AccessTokenMaxPerUser))
	session, err := service.CreateLoginSession(owner.Id, "password", "127.0.0.1", "activity-test")
	require.NoError(t, err)
	yesterday := model.ActivityDayStart(common.GetTimestamp()) - model.ActivityDaySeconds
	require.NoError(t, model.DB.Create(&[]model.UsageCashbackDay{
		{UserID: owner.Id, DayStart: yesterday, UsageQuota: 1600, RateBasisPoints: 500, DailyCapQuota: 60},
		{UserID: other.Id, DayStart: yesterday, UsageQuota: 4400, RateBasisPoints: 1000},
	}).Error)
	body, err := common.Marshal(map[string]any{"user_id": other.Id, "reward_quota": 5000, "day_start": yesterday})
	require.NoError(t, err)
	send := func(method, path, key string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "/api/user/"+path, strings.NewReader(string(body)))
		req.Header.Set("Content-Type", "application/json")
		if key != "" {
			req.Header.Set("Authorization", "Bearer "+key)
		}
		rec := httptest.NewRecorder()
		engine.ServeHTTP(rec, req)
		return rec
	}
	for _, path := range []string{"activities", "cashback", "activity-rewards/history"} {
		assert.Equal(t, http.StatusUnauthorized, send(http.MethodGet, path, "").Code)
		assert.Equal(t, http.StatusOK, send(http.MethodGet, path, readKey).Code)
	}
	var result struct {
		Success bool
		Data    struct{ History []model.UsageCashbackDay }
	}
	require.NoError(t, common.Unmarshal(send(http.MethodGet, "cashback?user_id="+strconv.Itoa(other.Id), readKey).Body.Bytes(), &result))
	require.True(t, result.Success)
	require.Len(t, result.Data.History, 1)
	assert.Equal(t, 1600, result.Data.History[0].UsageQuota)
	assert.Equal(t, 60, result.Data.History[0].RewardQuota)
	assert.Equal(t, http.StatusUnauthorized, send(http.MethodPost, "cashback/claim", "").Code)
	assert.Equal(t, http.StatusForbidden, send(http.MethodPost, "cashback/claim", readKey).Code)
	for _, want := range []bool{true, false} {
		var claim struct{ Success bool }
		res := send(http.MethodPost, "cashback/claim", session.AccessToken)
		require.NoError(t, common.Unmarshal(res.Body.Bytes(), &claim))
		require.Equal(t, want, claim.Success)
	}
	require.NoError(t, model.DB.First(&owner, owner.Id).Error)
	require.NoError(t, model.DB.First(&other, other.Id).Error)
	assert.Equal(t, 20, owner.Quota)
	assert.Equal(t, 30, other.Quota)
	account, err := model.GetActivityRewardAccount(owner.Id)
	require.NoError(t, err)
	assert.Equal(t, 60, account.CashbackQuota)
	body, err = common.Marshal(map[string]any{"user_id": other.Id, "revision": account.Revision})
	require.NoError(t, err)
	assert.Equal(t, http.StatusForbidden, send(http.MethodPost, "activity-rewards/transfer", readKey).Code)
	var request struct {
		Success bool
		Data    model.ActivityRewardRecord
	}
	require.NoError(t, common.Unmarshal(send(http.MethodPost, "activity-rewards/transfer", session.AccessToken).Body.Bytes(), &request))
	require.True(t, request.Success)
	assert.Equal(t, owner.Id, request.Data.UserID)
	assert.Equal(t, 60, request.Data.CashbackQuota)

	admin := model.User{Username: "activity-staff", AffCode: "act-staff", Role: common.RoleAdminUser, AuthVersion: 1, Status: common.UserStatusEnabled, Group: "default"}
	require.NoError(t, model.DB.Create(&admin).Error)
	suffix, err = common.GenerateRandomCharsKey(43)
	require.NoError(t, err)
	adminReadKey := model.AccessTokenPrefix + suffix
	reader := model.UserAccessToken{Name: "review list", TokenHash: model.AccessTokenFingerprint(adminReadKey), TokenHint: model.AccessTokenHint(adminReadKey)}
	require.NoError(t, reader.SetScopes([]string{"billing:read"}))
	require.NoError(t, model.CreateUserAccessToken(admin.Id, &reader, service.AccessTokenMaxPerUser))
	const queue = "activity-rewards/requests"
	assert.Equal(t, http.StatusForbidden, send(http.MethodGet, queue, session.AccessToken).Code)
	assert.Equal(t, http.StatusOK, send(http.MethodGet, queue, adminReadKey).Code)
	base := queue + "/" + strconv.FormatInt(request.Data.ID, 10)
	for _, path := range []string{base + "/approve", base + "/reject"} {
		assert.Equal(t, http.StatusUnauthorized, send(http.MethodPost, path, "").Code)
		assert.Equal(t, http.StatusForbidden, send(http.MethodPost, path, session.AccessToken).Code)
		assert.Equal(t, http.StatusForbidden, send(http.MethodPost, path, adminReadKey).Code)
	}
	staff, err := service.CreateLoginSession(admin.Id, "password", "127.0.0.1", "review-test")
	require.NoError(t, err)
	var decision struct{ Success bool }
	require.NoError(t, common.Unmarshal(send(http.MethodPost, base+"/approve", staff.AccessToken).Body.Bytes(), &decision))
	require.True(t, decision.Success)
	require.NoError(t, model.DB.First(&owner, owner.Id).Error)
	assert.Equal(t, 80, owner.Quota)
	require.NoError(t, model.DB.First(&other, other.Id).Error)
	assert.Equal(t, 30, other.Quota)
}

func TestReadOnlyBillingAccessCannotMutateSharedAccounts(t *testing.T) {
	setupRelayRouterTestDB(t)
	require.NoError(t, model.DB.AutoMigrate(&model.UserAccessToken{}, &model.AuditLog{}, &model.UpstreamBillingAccount{}, &model.UpstreamBillingAccountChannel{}))
	account := model.UpstreamBillingAccount{
		Id: "8b4848dc-6518-46fa-a175-653a1c9155f1", Name: "office bill", Kind: "sub2api", UsdRate: 1,
		PanelURL: "https://panel.example.test", Credential: "test-ciphertext-must-stay-on-server", Version: 1,
	}
	require.NoError(t, model.DB.Create(&account).Error)
	user := model.User{Username: "billing-reader", Role: common.RoleRootUser, Status: common.UserStatusEnabled, Group: "default"}
	require.NoError(t, model.DB.Create(&user).Error)
	suffix, err := common.GenerateRandomCharsKey(43)
	require.NoError(t, err)
	raw := model.AccessTokenPrefix + suffix
	token := model.UserAccessToken{Name: "cost report", TokenHash: model.AccessTokenFingerprint(raw), TokenHint: model.AccessTokenHint(raw)}
	require.NoError(t, token.SetScopes([]string{service.AccessTokenScopeOf(authz.ChannelCostRead)}))
	require.NoError(t, model.CreateUserAccessToken(user.Id, &token, service.AccessTokenMaxPerUser))
	engine := gin.New()
	SetApiRouter(engine)
	for _, tc := range []struct{ method, suffix string }{
		{http.MethodGet, ""}, {http.MethodPost, ""}, {http.MethodPut, "/" + account.Id}, {http.MethodDelete, "/" + account.Id},
	} {
		req := httptest.NewRequest(tc.method, "/api/channel-cost/accounts"+tc.suffix, nil)
		req.Header.Set("Authorization", "Bearer "+raw)
		rec := httptest.NewRecorder()
		engine.ServeHTTP(rec, req)
		if tc.method == http.MethodGet {
			require.Equal(t, http.StatusOK, rec.Code)
			assert.Contains(t, rec.Body.String(), account.Name)
			assert.NotContains(t, rec.Body.String(), account.Credential)
		} else {
			assert.Equal(t, http.StatusForbidden, rec.Code, tc.method)
		}
	}
}

func TestAccessTokenCatalogCoversEveryPermission(t *testing.T) {
	catalog := service.AccessTokenCatalog(1, common.RoleRootUser)
	scopes := map[string]bool{}
	resources := map[string]int{}
	for _, group := range catalog {
		for _, resource := range group.Resources {
			resources[resource.Resource]++
			for _, action := range resource.Actions {
				scopes[resource.Resource+":"+action.Action] = true
			}
		}
	}
	for _, permission := range authz.AllPermissions() {
		assert.True(t, scopes[service.AccessTokenScopeOf(permission)], "root catalog lacks %s", service.AccessTokenScopeOf(permission))
	}
	for resource, count := range resources {
		assert.Equal(t, 1, count, "resource %s appears in more than one catalog entry", resource)
	}
}

func TestAccessTokenVerificationScopesAreAllListed(t *testing.T) {
	files, err := filepath.Glob("../service/*.go")
	require.NoError(t, err)
	fileSet := token.NewFileSet()
	var scopes []string
	for _, file := range files {
		if strings.HasSuffix(file, "_test.go") {
			continue
		}
		parsed, err := parser.ParseFile(fileSet, file, nil, 0)
		require.NoError(t, err)
		for _, declaration := range parsed.Decls {
			general, ok := declaration.(*ast.GenDecl)
			if !ok || general.Tok != token.CONST {
				continue
			}
			for _, spec := range general.Specs {
				value := spec.(*ast.ValueSpec)
				for i, name := range value.Names {
					if !strings.HasPrefix(name.Name, "VerificationScope") || i >= len(value.Values) {
						continue
					}
					literal, ok := value.Values[i].(*ast.BasicLit)
					require.True(t, ok, name.Name)
					scope, err := strconv.Unquote(literal.Value)
					require.NoError(t, err)
					scopes = append(scopes, scope)
				}
			}
		}
	}
	require.NotEmpty(t, scopes)
	for _, scope := range scopes {
		_, listed := service.AccessTokenVerificationScope(scope)
		assert.True(t, listed, "verification scope %s has no access token rule", scope)
	}
}

func TestDashboardPOSTAliases(t *testing.T) {
	engine := newAccessTokenScopeTestEngine(t)
	handlers := make(map[string]string)
	for _, route := range engine.Routes() {
		handlers[route.Method+" "+route.Path] = route.Handler
	}
	samplePath := strings.NewReplacer(
		":id", "42", ":provider_id", "7", ":sid", "session", ":binding_type", "email",
		":node_name", "node-a", ":key", "example", ":version", "1.0.0",
	)
	for _, tc := range []struct{ original, postPath string }{
		{"DELETE /api/user/sessions/:sid", "/api/user/sessions/:sid/revoke"},
		{"DELETE /api/user/self", "/api/user/self/close"},
		{"PATCH /api/user/access_tokens/:id", "/api/user/access_tokens/:id/update"},
		{"DELETE /api/user/access_tokens/:id", "/api/user/access_tokens/:id/delete"},
		{"DELETE /api/user/access_tokens/legacy", "/api/user/access_tokens/legacy/revoke"},
		{"DELETE /api/user/passkey", "/api/user/passkey/remove"},
		{"DELETE /api/user/oauth/bindings/:provider_id", "/api/user/oauth/bindings/:provider_id/unbind"},
		{"DELETE /api/user/:id/oauth/bindings/:provider_id", "/api/user/:id/oauth/bindings/:provider_id/unbind"},
		{"DELETE /api/user/:id/bindings/:binding_type", "/api/user/:id/bindings/:binding_type/clear"},
		{"DELETE /api/user/:id", "/api/user/:id/delete"},
		{"DELETE /api/user/:id/reset_passkey", "/api/user/:id/reset_passkey"},
		{"DELETE /api/user/:id/2fa", "/api/user/:id/2fa/disable"},
		{"PATCH /api/subscription/admin/plans/:id", "/api/subscription/admin/plans/:id/status"},
		{"DELETE /api/subscription/admin/user_subscriptions/:id", "/api/subscription/admin/user_subscriptions/:id/delete"},
		{"PATCH /api/option/request_policy", "/api/option/request_policy"},
		{"PATCH /api/option/model_pricing", "/api/option/model_pricing"},
		{"DELETE /api/option/channel_affinity_cache", "/api/option/channel_affinity_cache/clear"},
		{"DELETE /api/custom-oauth-provider/:id", "/api/custom-oauth-provider/:id/delete"},
		{"DELETE /api/performance/disk_cache", "/api/performance/disk_cache/clear"},
		{"DELETE /api/performance/logs", "/api/performance/logs/clear"},
		{"DELETE /api/plugin/task/:key/versions/:version", "/api/plugin/task/:key/versions/:version/delete"},
		{"DELETE /api/token/:id", "/api/token/:id/delete"},
		{"DELETE /api/redemption/invalid", "/api/redemption/invalid/clear"},
		{"DELETE /api/redemption/:id", "/api/redemption/:id/delete"},
		{"DELETE /api/system-task/history", "/api/system-task/history/clear"},
		{"DELETE /api/system-info/stale-instances", "/api/system-info/stale-instances/clear"},
		{"DELETE /api/system-info/instances/:node_name", "/api/system-info/instances/:node_name/delete"},
		{"DELETE /api/prefill_group/:id", "/api/prefill_group/:id/delete"},
		{"DELETE /api/vendors/:id", "/api/vendors/:id/delete"},
		{"DELETE /api/models/:id", "/api/models/:id/delete"},
		{"DELETE /api/deployments/:id", "/api/deployments/:id/delete"},
		{"DELETE /api/channel/disabled", "/api/channel/disabled/clear"},
		{"DELETE /api/channel/:id", "/api/channel/:id/actions/delete"},
		{"DELETE /api/channel/ollama/delete", "/api/channel/ollama/delete"},
	} {
		t.Run(tc.original, func(t *testing.T) {
			post := "POST " + tc.postPath
			require.NotEmpty(t, handlers[tc.original])
			require.Equal(t, handlers[tc.original], handlers[post])
			originalRule, ok := middleware.AccessTokenRouteRule(tc.original)
			require.True(t, ok)
			postRule, ok := middleware.AccessTokenRouteRule(post)
			require.True(t, ok)
			assert.Equal(t, originalRule, postRule)

			for _, request := range []string{tc.original, post} {
				method, path, _ := strings.Cut(request, " ")
				req := httptest.NewRequest(method, samplePath.Replace(path), nil)
				req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
				req.Header.Set("Origin", "https://other.example")
				rec := httptest.NewRecorder()
				engine.ServeHTTP(rec, req)
				assert.Equal(t, http.StatusUnauthorized, rec.Code, request)
			}
		})
	}
}

func TestDashboardPOSTAuthorizationAndAudit(t *testing.T) {
	setupRelayRouterTestDB(t)
	require.NoError(t, model.DB.AutoMigrate(&model.UserAccessToken{}, &model.AuditLog{}, &model.Option{}))
	engine := gin.New()
	SetApiRouter(engine)
	user := model.User{Username: "post-user", AffCode: "post", Role: common.RoleRootUser, Group: "default", Status: common.UserStatusEnabled}
	require.NoError(t, model.DB.Create(&user).Error)
	raw := model.AccessTokenPrefix + strings.Repeat("a", 43)
	token := model.UserAccessToken{Name: "dashboard", TokenHash: model.AccessTokenFingerprint(raw), TokenHint: model.AccessTokenHint(raw)}
	require.NoError(t, token.SetScopes([]string{"api_key:write", "account_security:write", "ops:write", "option:write"}))
	require.NoError(t, model.CreateUserAccessToken(user.Id, &token, service.AccessTokenMaxPerUser))

	for _, tc := range []struct{ path, code string }{
		{"/api/models/42/delete", "ACCESS_TOKEN_SCOPE_DENIED"},
		{"/api/channel/42/actions/delete", "ACCESS_TOKEN_SCOPE_DENIED"},
		{"/api/user/access_tokens/1/update", "AUTH_SESSION_REQUIRED"},
		{"/api/user/access_tokens/1/delete", "AUTH_SESSION_REQUIRED"},
		{"/api/user/self/close", "SECURITY_PROOF_REQUIRED"},
	} {
		req := httptest.NewRequest(http.MethodPost, tc.path, nil)
		req.Header.Set("Authorization", "Bearer "+raw)
		rec := httptest.NewRecorder()
		engine.ServeHTTP(rec, req)
		require.Equal(t, http.StatusForbidden, rec.Code, tc.path)
		assert.Contains(t, rec.Body.String(), tc.code)
	}

	// A stale pricing change has the same conflict contract over both methods.
	const stale = `{"changes":[{"model_name":"example","expected_version":"outdated","pricing":{}}]}`
	for _, method := range []string{http.MethodPatch, http.MethodPost} {
		req := httptest.NewRequest(method, "/api/option/model_pricing", strings.NewReader(stale))
		req.Header.Set("Authorization", "Bearer "+raw)
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		engine.ServeHTTP(rec, req)
		require.Equal(t, http.StatusConflict, rec.Code, method)
		assert.JSONEq(t, `{"success":false,"message":"model pricing changed; reload before saving: example"}`, rec.Body.String())
	}

	key := model.Token{UserId: user.Id, Name: "test", Key: "dashboard-test-key"}
	require.NoError(t, model.DB.Create(&key).Error)
	for _, tc := range []struct {
		path, action string
		success      bool
	}{
		{"/api/token/" + strconv.Itoa(key.Id) + "/delete", "token.delete", true},
		{"/api/performance/logs/clear?mode=invalid", "performance.clear_logs", false},
	} {
		req := httptest.NewRequest(http.MethodPost, tc.path, nil)
		req.Header.Set("Authorization", "Bearer "+raw)
		rec := httptest.NewRecorder()
		engine.ServeHTTP(rec, req)
		require.Equal(t, http.StatusOK, rec.Code, tc.path)
		var entries []model.AuditLog
		require.NoError(t, model.LOG_DB.Where("action = ?", tc.action).Find(&entries).Error)
		require.Len(t, entries, 1)
		assert.Equal(t, http.MethodPost, entries[0].Method)
		assert.Equal(t, tc.success, entries[0].Success)
	}
	var count int64
	require.NoError(t, model.DB.Model(&model.Token{}).Where("id = ?", key.Id).Count(&count).Error)
	assert.Zero(t, count)
}
