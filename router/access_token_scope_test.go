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
			Limits map[string]int `json:"happywan_upload"`
		}
	}
	require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &response))
	assert.Equal(t, middleware.TaskPluginUploadLimits(), response.Data.Limits)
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
