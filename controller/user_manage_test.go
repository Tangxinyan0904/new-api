package controller

import (
	"bytes"
	"crypto/sha256"
	"errors"
	"fmt"
	"image"
	"image/png"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/service/authz"
	"github.com/QuantumNous/new-api/setting/console_setting"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/QuantumNous/new-api/setting/ratio_setting"
	"github.com/alicebob/miniredis/v2"
	"github.com/go-redis/redis/v8"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func TestImageStudioSuppliedKey(t *testing.T) {
	db := setupManageUserTestDB(t)
	require.NoError(t, db.AutoMigrate(&model.Ability{}))
	const group = "显式生图"
	const key = "fixture-supplied-only"
	const base = "https://127.0.0.1"
	const route = "/api/user/image-studio/key-generation"
	cfg := console_setting.GetConsoleSetting()
	saved := *cfg
	previousRatios := ratio_setting.GroupRatio2JSONString()
	t.Cleanup(func() { *cfg = saved; require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(previousRatios)) })
	cfg.ApiInfoEnabled, cfg.ApiInfo = true, `[{"url":"https://127.0.0.1"}]`
	require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(`{"显式生图":1}`))
	u := model.User{Username: "studio-key-member", Group: group, Status: common.UserStatusEnabled, Role: common.RoleCommonUser, AuthVersion: 1, AffCode: "keyimage"}
	require.NoError(t, db.Create(&u).Error)
	require.NoError(t, db.Create(&model.Ability{ChannelId: 1, Model: "gpt-image-2", Group: group, Enabled: true}).Error)
	session, err := service.CreateLoginSession(u.Id, "password", "127.0.0.1", "key-image-test")
	require.NoError(t, err)
	engine := gin.New()
	engine.POST(route, middleware.ImageStudioSuppliedKeyAuth, PrepareImageStudioSuppliedKey, middleware.ModelRequestRateLimit(), GenerateImageWithSuppliedKey)
	submit := func(token string, keys []string, selectedGroup, selectedModel, target string) *httptest.ResponseRecorder {
		reqbody, err := common.Marshal(map[string]any{"base_url": target, "group": selectedGroup, "model": selectedModel, "request": map[string]any{"model": selectedModel, "prompt": "private-prompt"}})
		require.NoError(t, err)
		req := httptest.NewRequest("POST", route, strings.NewReader(string(reqbody)))
		req.Header.Set("Content-Type", "application/json")
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		for _, v := range keys {
			req.Header.Add("X-Image-Studio-API-Key", v)
		}
		rec := httptest.NewRecorder()
		engine.ServeHTTP(rec, req)
		assert.Empty(t, req.Header.Get("X-Image-Studio-API-Key"))
		assert.NotContains(t, rec.Body.String(), key)
		assert.NotContains(t, rec.Body.String(), "private-prompt")
		return rec
	}
	for _, keys := range [][]string{nil, {key, key}, {key + "\nInjected"}, {key + "," + key}} {
		require.Equal(t, 400, submit(session.AccessToken, keys, group, "gpt-image-2", base).Code)
	}
	require.Equal(t, 401, submit("", []string{key}, group, "gpt-image-2", base).Code)
	require.Equal(t, 403, submit(session.AccessToken, []string{key}, "default", "gpt-image-2", base).Code)
	require.Equal(t, 403, submit(session.AccessToken, []string{key}, group, "other", base).Code)
	r := submit(session.AccessToken, []string{key}, group, "gpt-image-2", "https://other.example.test")
	require.Equal(t, 400, r.Code)
	assert.Contains(t, r.Body.String(), "This API address is not enabled")
	r = submit(session.AccessToken, []string{key}, group, "gpt-image-2", base)
	require.Equal(t, 400, r.Code)
	assert.Contains(t, r.Body.String(), "This API address is not enabled")

	t.Run("an edit cannot forward the supplied key to an unlisted address", func(t *testing.T) {
		require.NoError(t, db.Create(&model.Ability{ChannelId: 1, Model: "nano-banana-3", Group: group, Enabled: true}).Error)
		var body bytes.Buffer
		writer := multipart.NewWriter(&body)
		for name, value := range map[string]string{"base_url": "https://other.example.test", "model": "nano-banana-3", "group": group, "prompt": "private-prompt", "size": "4K", "task": "upscale"} {
			require.NoError(t, writer.WriteField(name, value))
		}
		part, err := writer.CreateFormFile("image[]", "sample.png")
		require.NoError(t, err)
		require.NoError(t, png.Encode(part, image.NewRGBA(image.Rect(0, 0, 2, 1))))
		require.NoError(t, writer.Close())
		req := httptest.NewRequest(http.MethodPost, route, &body)
		req.Header.Set("Content-Type", writer.FormDataContentType())
		req.Header.Set("Authorization", "Bearer "+session.AccessToken)
		req.Header.Set("X-Image-Studio-API-Key", key)
		rec := httptest.NewRecorder()
		engine.ServeHTTP(rec, req)
		require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
		assert.Contains(t, rec.Body.String(), "This API address is not enabled")
		assert.Empty(t, req.Header.Get("X-Image-Studio-API-Key"))
		assert.NotContains(t, rec.Body.String(), key)
		assert.NotContains(t, rec.Body.String(), "private-prompt")
	})
}

func TestImageStudioRouteTicket(t *testing.T) {
	db := setupManageUserTestDB(t)
	const group = "线路生图"
	const route = "/pg/images/generations"
	const ticketEndpoint = "/api/user/image-studio/route-ticket"
	const target = "https://edge.test/gateway/v1/"
	const payload = `{"model":"image-model","prompt":"a tree"}`
	config := console_setting.GetConsoleSetting()
	previous := *config
	previousRatios := ratio_setting.GroupRatio2JSONString()
	t.Cleanup(func() {
		*config = previous
		require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(previousRatios))
	})
	config.ApiInfoEnabled, config.ApiInfo = true, `[{"url":"https://edge.test/gateway/v1/"}]`
	require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(`{"线路生图":1}`))
	member := model.User{Username: "route-member", Group: group, Status: common.UserStatusEnabled, Role: common.RoleCommonUser, AuthVersion: 1, AffCode: "rtimage"}
	require.NoError(t, db.Create(&member).Error)
	bundle, err := service.CreateLoginSession(member.Id, "password", "127.0.0.1", "route-test")
	require.NoError(t, err)
	engine := gin.New()
	engine.POST(ticketEndpoint, middleware.UserAuth(), IssueImageStudioRouteTicket)
	const capabilityRoute = "/pg/image-studio/capabilities"
	engine.GET(capabilityRoute, ImageStudioCapabilities)
	engine.POST(route, middleware.ImageStudioAuth(), func(c *gin.Context) {
		assert.Equal(t, member.Id, c.GetInt("id"))
		assert.Equal(t, member.Group, c.GetString("user_group"))
		assert.Empty(t, c.GetHeader("X-Image-Studio-Ticket"))
		data, err := c.GetRawData()
		require.NoError(t, err)
		assert.Equal(t, payload, string(data))
		c.Status(http.StatusNoContent)
	})
	engine.GET("/api/user/self", middleware.UserAuth(), func(c *gin.Context) { c.Status(http.StatusNoContent) })
	var issued service.ImageStudioRouteTicket
	issue := func(base, selectedGroup string, want int) string {
		input, err := common.Marshal(service.ImageStudioRouteRequest{BaseURL: base, Path: route, Group: selectedGroup, BodySHA256: fmt.Sprintf("%x", sha256.Sum256([]byte(payload)))})
		require.NoError(t, err)
		req := httptest.NewRequest("POST", ticketEndpoint, strings.NewReader(string(input)))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+bundle.AccessToken)
		rec := httptest.NewRecorder()
		engine.ServeHTTP(rec, req)
		require.Equal(t, want, rec.Code)
		if want != 200 {
			return ""
		}
		var response struct {
			Data service.ImageStudioRouteTicket `json:"data"`
		}
		require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &response))
		require.NotEmpty(t, response.Data.Ticket)
		issued = response.Data
		return response.Data.Ticket
	}
	redeem := func(host, selectedGroup, body, ticket string) int {
		req := httptest.NewRequest("POST", "https://"+host+route+"?group="+url.QueryEscape(selectedGroup), strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Image-Studio-Ticket", ticket)
		rec := httptest.NewRecorder()
		engine.ServeHTTP(rec, req)
		return rec.Code
	}
	issue("https://other.test", "线路生图", http.StatusBadRequest)
	issue(target, "Hidden生图", http.StatusForbidden)
	ticket := issue(target, group, 200)
	check := func(host, probe string) string {
		req := httptest.NewRequest("GET", "https://"+host+capabilityRoute, nil)
		req.Header.Set("X-Image-Studio-Probe", probe)
		rec := httptest.NewRecorder()
		engine.ServeHTTP(rec, req)
		require.Equal(t, http.StatusOK, rec.Code)
		var result struct {
			Data struct {
				Protocol     string
				Confirmation string
			}
		}
		require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &result))
		assert.Equal(t, "image-studio-route-v1", result.Data.Protocol)
		return result.Data.Confirmation
	}
	require.NotEmpty(t, issued.Confirmation)
	require.NotEmpty(t, issued.Probe)
	assert.Empty(t, check("edge.test", ""))
	assert.Empty(t, check("edge.test", strings.Repeat("0", 64)))
	assert.Empty(t, check("other.test", issued.Probe))
	assert.Equal(t, issued.Confirmation, check("edge.test", issued.Probe))
	originalSecret := common.SessionSecret
	common.SessionSecret = "independent-staging-secret"
	assert.NotEqual(t, issued.Confirmation, check("edge.test", issued.Probe))
	common.SessionSecret = originalSecret
	assert.Equal(t, 401, redeem("edge.test", group, payload, issued.Probe))
	req := httptest.NewRequest("GET", "/api/user/self", nil)
	req.Header.Set("X-Image-Studio-Ticket", ticket)
	rec := httptest.NewRecorder()
	engine.ServeHTTP(rec, req)
	assert.Equal(t, 401, rec.Code)
	assert.Equal(t, 401, redeem("other.test", group, payload, ticket))
	_, _, err = service.RedeemImageStudioRouteTicket(ticket, "edge.test", "/pg/models/banana:generateContent", group, []byte(payload))
	assert.ErrorIs(t, err, model.ErrAuthFlowInvalid)
	assert.Equal(t, 401, redeem("edge.test", "Another生图", payload, ticket))
	assert.Equal(t, 401, redeem("edge.test", group, payload+" ", ticket))
	assert.Equal(t, 204, redeem("edge.test", group, payload, ticket))
	assert.Empty(t, check("edge.test", issued.Probe))
	assert.Equal(t, 401, redeem("edge.test", group, payload, ticket))

	t.Run("edit grant binds all multipart bytes and rejects replay", func(t *testing.T) {
		const path = "/pg/images/edits"
		const raw = "--upload\r\nContent-Disposition: form-data; name=\"image[]\"; filename=\"a.png\"\r\n\r\nimage bytes\r\n--upload--\r\n"
		engine.POST(path, middleware.ImageStudioAuth(), func(c *gin.Context) {
			assert.Equal(t, member.Id, c.GetInt("id"))
			data, err := c.GetRawData()
			require.NoError(t, err)
			assert.Equal(t, raw, string(data))
			c.Status(http.StatusNoContent)
		})
		data, err := common.Marshal(service.ImageStudioRouteRequest{BaseURL: target, Path: path, Group: group, BodySHA256: fmt.Sprintf("%x", sha256.Sum256([]byte(raw)))})
		require.NoError(t, err)
		req := httptest.NewRequest("POST", ticketEndpoint, bytes.NewReader(data))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+bundle.AccessToken)
		rec := httptest.NewRecorder()
		engine.ServeHTTP(rec, req)
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var reply struct {
			Data service.ImageStudioRouteTicket `json:"data"`
		}
		require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &reply))
		for _, tc := range []struct {
			body   string
			status int
		}{{raw + "x", 401}, {raw, 204}, {raw, 401}} {
			req = httptest.NewRequest("POST", "https://edge.test"+path+"?group="+url.QueryEscape(group), strings.NewReader(tc.body))
			req.Header.Set("Content-Type", "multipart/form-data; boundary=upload")
			req.Header.Set("X-Image-Studio-Ticket", reply.Data.Ticket)
			rec = httptest.NewRecorder()
			engine.ServeHTTP(rec, req)
			assert.Equal(t, tc.status, rec.Code)
		}
	})

	overlap := issue(target, group, 200)
	start := make(chan struct{})
	outcomes := make(chan error, 2)
	for range 2 {
		go func() {
			<-start
			_, _, err := service.RedeemImageStudioRouteTicket(overlap, "edge.test", route, group, []byte(payload))
			outcomes <- err
		}()
	}
	close(start)
	results := []error{<-outcomes, <-outcomes}
	assert.ElementsMatch(t, []error{nil, model.ErrAuthFlowConsumed}, results)

	expired := issue(target, group, 200)
	require.NoError(t, db.Model(&model.AuthFlow{}).Where("user_id = ? AND consumed_at IS NULL", member.Id).Update("expires_at", time.Now().Add(-time.Minute)).Error)
	assert.Empty(t, check("edge.test", issued.Probe))
	assert.Equal(t, 401, redeem("edge.test", group, payload, expired))
	revoked := issue(target, group, 200)
	config.ApiInfo = "[]"
	assert.Equal(t, 401, redeem("edge.test", group, payload, revoked))
	config.ApiInfo = `[{"url":"https://edge.test/gateway/v1/"}]`
	require.NoError(t, db.Model(&model.UserSession{}).Where("user_id = ?", member.Id).Update("status", model.UserSessionStatusRevoked).Error)
	assert.Equal(t, 401, redeem("edge.test", group, payload, revoked))
}

func setupManageUserTestDB(t *testing.T) *gorm.DB {
	t.Helper()
	require.NoError(t, i18n.Init())
	previousDB, previousLogDB := model.DB, model.LOG_DB
	previousRedisEnabled, previousSecret := common.RedisEnabled, common.SessionSecret
	previousMainDatabaseType, previousLogDatabaseType := common.MainDatabaseType(), common.LogDatabaseType()
	dialect := os.Getenv("TEST_MANAGE_USER_DIALECT")
	if dialect == "" {
		dialect = "sqlite"
	}
	databaseTypes := map[string]common.DatabaseType{
		"sqlite": common.DatabaseTypeSQLite, "mysql": common.DatabaseTypeMySQL, "postgres": common.DatabaseTypePostgreSQL,
	}
	require.Contains(t, databaseTypes, dialect)
	dsn := os.Getenv("TEST_" + strings.ToUpper(dialect) + "_DSN")
	db, _ := newAuditTestDatabase(t, dialect, dsn)
	logDB := db
	if os.Getenv("TEST_MANAGE_USER_SEPARATE_LOG_DB") == "1" {
		logDB, _ = newAuditTestDatabase(t, dialect, dsn)
	}
	model.DB, model.LOG_DB = db, logDB
	common.RedisEnabled = false
	common.SessionSecret = "manage-user-test-secret"
	common.SetDatabaseTypes(databaseTypes[dialect], databaseTypes[dialect])

	t.Cleanup(func() {
		model.DB, model.LOG_DB = previousDB, previousLogDB
		common.RedisEnabled, common.SessionSecret = previousRedisEnabled, previousSecret
		common.SetDatabaseTypes(previousMainDatabaseType, previousLogDatabaseType)
		sqlDB, err := db.DB()
		if err == nil {
			_ = sqlDB.Close()
		}
		if logDB != db {
			sqlLogDB, err := logDB.DB()
			if err == nil {
				_ = sqlLogDB.Close()
			}
		}
	})
	require.NoError(t, db.AutoMigrate(&model.InvoiceAdjustment{}, &model.User{}, &model.UserSession{}, &model.CasbinRule{}, &model.AuthzRole{}, &model.AuthFlow{}, &model.TwoFA{}, &model.PasskeyCredential{}, &model.UserAccessToken{}))
	require.NoError(t, logDB.AutoMigrate(&model.Log{}, &model.AuditLog{}))
	versionQuery := "SELECT version()"
	if dialect == "sqlite" {
		versionQuery = "SELECT sqlite_version()"
	}
	var version string
	require.NoError(t, db.Raw(versionQuery).Scan(&version).Error)
	t.Logf("database: %s %s, separate log database: %v", dialect, version, logDB != db)
	return db
}

func performManageUserRequest(t *testing.T, body string) *httptest.ResponseRecorder {
	t.Helper()
	return performVerifiedManageUserRequest(t, body, service.AuthIdentity{UserID: 9999}, "")
}

func TestAdminUserListShowsGrantedSpinsIndependentlyOfWallet(t *testing.T) {
	db := setupManageUserTestDB(t)
	require.NoError(t, db.AutoMigrate(&model.WheelAccount{}, &model.WheelGrant{}, &model.WheelDraw{}, &model.ActivityRewardAccount{}, &model.ActivityRewardRecord{}))
	staff := model.User{Username: "wheel-staff", Role: common.RoleAdminUser, Status: common.UserStatusEnabled, AffCode: "qa-staff"}
	member := model.User{Username: "wheel-member", Role: common.RoleCommonUser, Status: common.UserStatusEnabled, Quota: 800, AffCode: "qa-user"}
	require.NoError(t, db.Create(&staff).Error)
	require.NoError(t, db.Create(&member).Error)
	router := gin.New()
	router.Use(func(c *gin.Context) {
		c.Set("id", staff.Id)
		c.Set("role", staff.Role)
		c.Set("username", staff.Username)
	})
	router.POST("/api/user/:id/wheel/spins", AddUserWheelSpins)
	router.GET("/api/user/search", SearchUsers)
	const request = `{"request_id":"11223344-1122-4011-8822-112233445566","amount":20}`
	for range 2 {
		response := httptest.NewRecorder()
		router.ServeHTTP(response, httptest.NewRequest(http.MethodPost, fmt.Sprintf("/api/user/%d/wheel/spins", member.Id), strings.NewReader(request)))
		var result struct{ Success bool }
		require.NoError(t, common.Unmarshal(response.Body.Bytes(), &result))
		require.True(t, result.Success, response.Body.String())
	}
	var auditCount int64
	require.NoError(t, model.LOG_DB.Model(&model.AuditLog{}).Where("action = ?", "user.wheel_spins_add").Count(&auditCount).Error)
	assert.EqualValues(t, 1, auditCount)
	_, err := model.AdjustUserQuota(member.Id, staff.Id, staff.Role, "override", 0)
	require.NoError(t, err)

	response := httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/api/user/search?keyword=wheel-member", nil))
	var page struct {
		Success bool
		Data    struct {
			Items []struct {
				ID    int   `json:"id"`
				Quota int   `json:"quota"`
				Spins int64 `json:"wheel_spins"`
			} `json:"items"`
		}
	}
	require.NoError(t, common.Unmarshal(response.Body.Bytes(), &page))
	require.True(t, page.Success, response.Body.String())
	require.Len(t, page.Data.Items, 1)
	assert.Equal(t, member.Id, page.Data.Items[0].ID)
	assert.Zero(t, page.Data.Items[0].Quota)
	assert.EqualValues(t, 20, page.Data.Items[0].Spins)

	// The twenty chances still work through the activity-center endpoints.
	originalConfig, err := common.Marshal(operation_setting.GetWheelConfig())
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, operation_setting.LoadWheelConfig(string(originalConfig))) })
	require.NoError(t, operation_setting.LoadWheelConfig(`{"enabled":true,"prizes":[{"amount_usd":0.25,"weight":1}]}`))
	userRoutes := router.Group("/api/user", func(c *gin.Context) { c.Set("id", member.Id); c.Set("role", member.Role) })
	userRoutes.POST("/wheel/draw", DrawActivityWheel)
	userRoutes.GET("/wheel", GetActivityWheel)
	response = httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/api/user/wheel/draw", strings.NewReader(`{"count":20,"request_id":"6609580b-39ea-4730-b80a-ba8717f56e23"}`)))
	var batch struct {
		Success bool
		Data    model.WheelDraw
	}
	require.NoError(t, common.Unmarshal(response.Body.Bytes(), &batch))
	require.True(t, batch.Success, response.Body.String())
	assert.Len(t, batch.Data.Rewards, 20)
	assert.Equal(t, 5.0, batch.Data.TotalUSD)
	response = httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/api/user/wheel", nil))
	var state struct {
		Success bool
		Data    struct {
			Spins     int64
			Threshold int `json:"threshold_usd"`
			History   []model.WheelDraw
		}
	}
	require.NoError(t, common.Unmarshal(response.Body.Bytes(), &state))
	require.True(t, state.Success, response.Body.String())
	assert.Zero(t, state.Data.Spins)
	assert.Equal(t, 50, state.Data.Threshold)
	require.Len(t, state.Data.History, 1)
	assert.Equal(t, batch.Data.RequestID, state.Data.History[0].RequestID)
	retry := httptest.NewRecorder()
	router.ServeHTTP(retry, httptest.NewRequest(http.MethodPost, "/api/user/wheel/draw", strings.NewReader(`{"count":20,"request_id":"6609580b-39ea-4730-b80a-ba8717f56e23"}`)))
	assert.Contains(t, retry.Body.String(), `"success":true`)
	require.NoError(t, model.LOG_DB.Model(&model.AuditLog{}).Where("user_id = ? AND action = ?", member.Id, "activity.wheel.reward").Count(&auditCount).Error)
	assert.EqualValues(t, 1, auditCount)
}

func TestCashbackClaimRecordsOnlyOneCreditAndAudit(t *testing.T) {
	db := setupManageUserTestDB(t)
	require.NoError(t, db.AutoMigrate(&model.UsageCashbackDay{}, &model.ActivityRewardAccount{}, &model.ActivityRewardRecord{}))
	user := model.User{Username: "usage-bonus", AffCode: "usage-bonus", Role: common.RoleCommonUser, Status: common.UserStatusEnabled, Quota: 20}
	require.NoError(t, db.Create(&user).Error)
	day := model.ActivityDayStart(common.GetTimestamp()) - model.ActivityDaySeconds
	require.NoError(t, db.Create(&model.UsageCashbackDay{UserID: user.Id, DayStart: day, UsageQuota: 9000, RateBasisPoints: 550, DailyCapQuota: 400}).Error)
	for _, expected := range []bool{true, false} {
		response := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(response)
		c.Request = httptest.NewRequest(http.MethodPost, "/api/user/cashback/claim", strings.NewReader(fmt.Sprintf(`{"day_start":%d}`, day)))
		c.Set("id", user.Id)
		c.Set("role", user.Role)
		ClaimUsageCashback(c)
		var payload struct {
			Success bool
			Data    model.UsageCashbackDay
		}
		require.NoError(t, common.Unmarshal(response.Body.Bytes(), &payload))
		require.Equal(t, expected, payload.Success)
		if expected {
			assert.Equal(t, 400, payload.Data.RewardQuota)
			assert.Positive(t, payload.Data.ClaimedAt)
		}
	}
	require.NoError(t, db.First(&user, user.Id).Error)
	assert.Equal(t, 20, user.Quota, "claiming a reward does not credit the wallet")
	var entries []model.AuditLog
	require.NoError(t, model.LOG_DB.Where("user_id = ? AND action = ?", user.Id, "activity.cashback.claim").Find(&entries).Error)
	require.Len(t, entries, 1)
	assert.Contains(t, entries[0].Content, "in usage cashback")
	require.NotNil(t, entries[0].Other.Op)
	assert.Equal(t, "400", auditParamJSON(t, entries[0].Other.Op.Params["quota"]))
}

func TestActivityNoticesPersistAndReplaceOnlyThePublishedCopy(t *testing.T) {
	db := setupManageUserTestDB(t)
	require.NoError(t, db.AutoMigrate(&model.Option{}, &model.SystemTask{}, &model.ActivityRewardAccount{}))
	const key = "console_setting.activity_notices"
	previousOptions, previousConsole := common.OptionMap, *console_setting.GetConsoleSetting()
	common.OptionMap = map[string]string{}
	t.Cleanup(func() {
		common.OptionMap = previousOptions
		*console_setting.GetConsoleSetting() = previousConsole
	})

	read := func() map[string]string {
		rec := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(rec)
		c.Set("id", 42)
		c.Request = httptest.NewRequest(http.MethodGet, "/api/user/activities", nil)
		GetActivityCenter(c)
		var response struct {
			Success bool
			Data    struct{ Notices map[string]string }
		}
		require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &response))
		require.True(t, response.Success)
		return response.Data.Notices
	}
	notices := map[string]string{
		"wheel":         "🎁",
		"cashback":      "**Yesterday**\n<b>Claim now</b>",
		"invite":        strings.Repeat("🎉", 4000),
		"invite_slogan": strings.Repeat("🌟", 32) + "\nNikoAPI",
	}
	raw, err := common.Marshal(notices)
	require.NoError(t, err)
	require.NoError(t, model.UpdateOption(key, string(raw)))
	require.Equal(t, notices, read())

	for _, invalid := range []string{
		"null", "[]", `{"other":"unknown"}`, `{"wheel":null}`, `{"invite":1}`,
		`{"cashback":"` + strings.Repeat("奖", 4001) + `"}`,
		`{"invite_slogan":null}`, `{"invite_slogan":"A\nB\nC"}`,
		`{"invite_slogan":"First\n` + strings.Repeat("星", 33) + `"}`,
	} {
		require.Error(t, model.UpdateOption(key, invalid))
	}
	var saved model.Option
	require.NoError(t, db.Where(&model.Option{Key: key}).First(&saved).Error)
	assert.JSONEq(t, string(raw), saved.Value)
	assert.Equal(t, notices, read())
	require.NoError(t, model.UpdateOption(key, `{"cashback":"Yesterday only"}`))
	assert.Equal(t, map[string]string{"cashback": "Yesterday only"}, read())
	require.NoError(t, model.UpdateOption(key, "{}"))
	assert.Empty(t, read())
}

func TestActivityRewardTransferAudit(t *testing.T) {
	db := setupManageUserTestDB(t)
	require.NoError(t, db.AutoMigrate(&model.UsageCashbackDay{}, &model.ActivityRewardAccount{}, &model.ActivityRewardRecord{}))
	user := model.User{Username: "reward-user", DisplayName: "Rewards", Role: common.RoleCommonUser, Status: common.UserStatusEnabled, AffCode: "act-user", AffQuota: 100, Quota: 20}
	admin := model.User{Username: "reward-admin", Role: common.RoleAdminUser, Status: common.UserStatusEnabled, AffCode: "act-adm"}
	require.NoError(t, db.Create(&user).Error)
	require.NoError(t, db.Create(&admin).Error)
	require.NoError(t, db.Create(&model.ActivityRewardAccount{UserID: user.Id, WheelQuota: 200, CashbackQuota: 100, Revision: 1}).Error)
	engine := gin.New()
	me := engine.Group("/self", func(c *gin.Context) { c.Set("id", user.Id); c.Set("role", user.Role); c.Set("username", user.Username) })
	me.GET("/activities", GetActivityCenter)
	me.POST("/transfer", RequestActivityTransfer)
	me.POST("/claim", ClaimUsageCashback)
	me.GET("/history", ListSelfActivityRewards)
	staff := engine.Group("/admin", func(c *gin.Context) {
		c.Set("id", admin.Id)
		c.Set("role", admin.Role)
		c.Set("username", admin.Username)
	})
	staff.GET("/requests", ListActivityTransfers)
	staff.POST("/:id/approve", ApproveActivityTransfer)
	staff.POST("/:id/reject", RejectActivityTransfer)
	call := func(method, path, body string, ok bool) common.RawMessage {
		rec := httptest.NewRecorder()
		engine.ServeHTTP(rec, httptest.NewRequest(method, path, strings.NewReader(body)))
		var result struct {
			Success bool
			Data    common.RawMessage
		}
		require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &result))
		require.Equal(t, ok, result.Success, rec.Body.String())
		return result.Data
	}
	var center struct{ Rewards model.ActivityRewardAccount }
	require.NoError(t, common.Unmarshal(call("GET", "/self/activities", "", true), &center))
	assert.Equal(t, 200, center.Rewards.WheelQuota)
	var request model.ActivityRewardRecord
	require.NoError(t, common.Unmarshal(call("POST", "/self/transfer", fmt.Sprintf(`{"revision":1,"user_id":%d,"quota":9999}`, admin.Id), true), &request))
	require.Equal(t, user.Id, request.UserID)
	assert.Equal(t, model.ActivityRewardPending, request.Status)
	assert.Equal(t, 200, request.WheelQuota)
	assert.Equal(t, 100, request.CashbackQuota)
	call("POST", "/self/transfer", `{"revision":1}`, false)
	var queue struct {
		Total int
		Items []model.ActivityRewardReviewItem
	}
	require.NoError(t, common.Unmarshal(call("GET", "/admin/requests?status=pending", "", true), &queue))
	require.Len(t, queue.Items, 1)
	assert.Equal(t, user.Username, queue.Items[0].Username)
	assert.Equal(t, request.ID, queue.Items[0].ID)
	first := fmt.Sprintf("/admin/%d", request.ID)
	call("POST", first+"/reject", `{"void":true,"reason":" "}`, false)
	call("POST", first+"/reject", fmt.Sprintf(`{"void":true,"reason":"%s"}`, strings.Repeat("字", 256)), false)
	call("POST", first+"/reject", `{"reason":"please check"}`, true)
	call("POST", first+"/approve", "", false)
	var self struct {
		Total int
		Items []model.ActivityRewardRecord
	}
	require.NoError(t, common.Unmarshal(call("GET", fmt.Sprintf("/self/history?user_id=%d", admin.Id), "", true), &self))
	require.Len(t, self.Items, 1)
	assert.Equal(t, "please check", self.Items[0].Reason)
	assert.Equal(t, model.ActivityRewardReturned, self.Items[0].Status)
	assert.Zero(t, self.Items[0].ReviewedBy)
	require.NoError(t, common.Unmarshal(call("GET", "/self/activities", "", true), &center))
	require.NoError(t, common.Unmarshal(call("POST", "/self/transfer", fmt.Sprintf(`{"revision":%d}`, center.Rewards.Revision), true), &request))
	next := fmt.Sprintf("/admin/%d/approve", request.ID)
	call("POST", next, "", true)
	call("POST", next, "", false)
	day := model.ActivityDayStart(common.GetTimestamp()) - model.ActivityDaySeconds
	require.NoError(t, db.Create(&model.UsageCashbackDay{UserID: user.Id, DayStart: day, UsageQuota: 9000, RateBasisPoints: 500}).Error)
	call("POST", "/self/claim", fmt.Sprintf(`{"day_start":%d}`, day), true)
	require.NoError(t, common.Unmarshal(call("GET", "/self/activities", "", true), &center))
	require.NoError(t, common.Unmarshal(call("POST", "/self/transfer", fmt.Sprintf(`{"revision":%d}`, center.Rewards.Revision), true), &request))
	call("POST", fmt.Sprintf("/admin/%d/reject", request.ID), `{"void":true,"reason":"  invalid reward  "}`, true)
	require.NoError(t, common.Unmarshal(call("GET", "/admin/requests?status=voided", "", true), &queue))
	require.Len(t, queue.Items, 1)
	assert.Equal(t, "invalid reward", queue.Items[0].Reason)
	assert.Equal(t, admin.Id, queue.Items[0].ReviewedBy)
	require.NoError(t, common.Unmarshal(call("GET", "/self/history", "", true), &self))
	require.Len(t, self.Items, 4)
	assert.Equal(t, model.ActivityRewardVoided, self.Items[0].Status)
	assert.Equal(t, "invalid reward", self.Items[0].Reason)
	logs, total, err := model.GetAuditLogs(model.AuditLogFilter{UserId: user.Id, SelfView: true, Category: model.AuditCategoryOperation}, 0, 10, user.Role)
	require.NoError(t, err)
	require.EqualValues(t, 3, total)
	for _, log := range logs {
		assert.Nil(t, log.Other.AdminInfo)
		assert.Empty(t, log.Ip)
		assert.Empty(t, log.UserAgent)
	}
	require.NoError(t, db.First(&user, user.Id).Error)
	assert.Equal(t, 320, user.Quota)
	assert.Equal(t, 100, user.AffQuota, "affiliate credit is independent")
	for _, entry := range []struct {
		action string
		userID int
		count  int64
	}{
		{"activity.transfer.request", user.Id, 3},
		{"activity.transfer.approved", user.Id, 1},
		{"activity.transfer.approved", admin.Id, 1},
		{"activity.transfer.returned", user.Id, 1},
		{"activity.transfer.returned", admin.Id, 1},
		{"activity.transfer.voided", admin.Id, 1},
		{"activity.transfer.voided", user.Id, 1},
	} {
		var count int64
		require.NoError(t, model.LOG_DB.Model(&model.AuditLog{}).Where("action = ? AND user_id = ?", entry.action, entry.userID).Count(&count).Error)
		assert.Equal(t, entry.count, count, entry.action)
	}
}

func TestWheelSettingsRejectAnInvalidPoolWithoutReplacingTheActiveOne(t *testing.T) {
	db := setupManageUserTestDB(t)
	require.NoError(t, db.AutoMigrate(&model.Option{}, &model.SystemTask{}))
	saved, err := common.Marshal(operation_setting.GetWheelConfig())
	require.NoError(t, err)
	previousUnit := common.QuotaPerUnit
	common.QuotaPerUnit = 500_000
	previousOptions := common.OptionMap
	common.OptionMap = map[string]string{}
	t.Cleanup(func() {
		common.OptionMap = previousOptions
		common.QuotaPerUnit = previousUnit
		require.NoError(t, operation_setting.LoadWheelConfig(string(saved)))
	})
	const pool = `{"enabled":true,"prizes":[{"amount_usd":0,"weight":80},{"amount_usd":0.05,"weight":20}]}`
	require.NoError(t, model.UpdateOption(operation_setting.WheelOptionKey, pool))
	require.Error(t, model.UpdateOption("QuotaPerUnit", "100.123"), "changing the unit must not invalidate active prizes")
	for _, invalid := range []string{
		`{"enabled":true,"prizes":[]}`,
		`{"enabled":true,"prizes":[{"weight":2}]}`,
		`{"enabled":true,"prizes":[{"amount_usd":1,"weight":0}]}`,
		`{"enabled":true,"prizes":[{"amount_usd":-0.01,"weight":2}]}`,
		`{"enabled":true,"prizes":[{"amount_usd":0.0000001,"weight":2}]}`,
	} {
		require.Error(t, model.UpdateOption(operation_setting.WheelOptionKey, invalid))
	}
	var stored model.Option
	require.NoError(t, db.Where(&model.Option{Key: operation_setting.WheelOptionKey}).First(&stored).Error)
	assert.JSONEq(t, pool, stored.Value)
	active, err := common.Marshal(operation_setting.GetWheelConfig())
	require.NoError(t, err)
	assert.JSONEq(t, pool, string(active))
	// A follower may load this valid persisted pool before its matching
	// QuotaPerUnit=1,000,000 option. It must not silently disable the activity.
	const microPool = `{"enabled":true,"prizes":[{"amount_usd":0.000001,"weight":1}]}`
	require.Error(t, operation_setting.ValidateWheelConfig(microPool))
	require.NoError(t, operation_setting.LoadWheelConfig(microPool))
	assert.True(t, operation_setting.GetWheelConfig().Enabled)
}

// performVerifiedManageUserRequest drives ManageUser as the root operator from
// a dashboard login session, carrying the step-up proof status or role changes need.
func performVerifiedManageUserRequest(t *testing.T, body string, identity service.AuthIdentity, proof string) *httptest.ResponseRecorder {
	t.Helper()
	gin.SetMode(gin.TestMode)
	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Request = httptest.NewRequest(http.MethodPost, "/api/user/manage", strings.NewReader(body))
	c.Request.Header.Set("Content-Type", "application/json")
	if proof != "" {
		c.Request.Header.Set("X-Security-Proof", proof)
	}
	c.Set("id", identity.UserID)
	c.Set("role", common.RoleRootUser)
	c.Set("username", "root-operator")
	c.Set("session_id", identity.SessionID)
	c.Set("auth_version", identity.UserAuthVersion)
	c.Set("session_version", identity.SessionVersion)
	c.Set(common.RequestIdKey, "quota-test-request")
	ManageUser(c)
	return recorder
}

// manageUserProof signs the root operator in and issues a password-method proof
// bound to one ManageUser operation.
func manageUserProof(t *testing.T, db *gorm.DB, operation service.VerificationOperation) (service.AuthIdentity, string) {
	t.Helper()
	operator := createQuotaTestOperator(t, db, common.RoleRootUser)
	require.NoError(t, model.PublishUserAuthCache(operator.Id))
	bundle, err := service.CreateLoginSession(operator.Id, "password", "127.0.0.1", "manage-user-test")
	require.NoError(t, err)
	identity, err := service.ParseAccessToken(bundle.AccessToken)
	require.NoError(t, err)
	binding, err := service.BindVerificationOperation(operation)
	require.NoError(t, err)
	proof, _, err := service.IssueSecurityProof(identity, service.VerificationMethodPassword, binding)
	require.NoError(t, err)
	return identity, proof
}

func TestManageUserDisableAdvancesAuthVersionOnceAndRevokesSession(t *testing.T) {
	db := setupManageUserTestDB(t)
	now := time.Now().Unix()
	user := model.User{
		Username: "managed-disable-user", Password: "password", Role: common.RoleCommonUser,
		Status: common.UserStatusEnabled, Group: "default", AuthVersion: 1,
	}
	require.NoError(t, db.Create(&user).Error)
	require.NoError(t, db.Create(&model.UserSession{
		SID: "managed-disable-session", UserID: user.Id, Version: 1, UserAuthVersion: 1,
		Status: model.UserSessionStatusActive, RefreshHash: "refresh-hash", LoginMethod: "password",
		LastActiveAt: now, ExpiresAt: now + 3600,
	}).Error)

	identity, proof := manageUserProof(t, db, service.VerificationOperation{Scope: service.VerificationScopeAdminUserManage, Context: []byte(fmt.Sprintf(`{"user_id":%d,"action":"disable"}`, user.Id))})
	recorder := performVerifiedManageUserRequest(t, fmt.Sprintf(`{"id":%d,"action":"disable"}`, user.Id), identity, proof)
	assert.Equal(t, http.StatusOK, recorder.Code)
	assert.Contains(t, recorder.Body.String(), `"success":true`)

	var updated model.User
	require.NoError(t, db.First(&updated, user.Id).Error)
	assert.Equal(t, common.UserStatusDisabled, updated.Status)
	assert.EqualValues(t, 2, updated.AuthVersion)
	var session model.UserSession
	require.NoError(t, db.First(&session, "sid = ?", "managed-disable-session").Error)
	assert.Equal(t, model.UserSessionStatusRevoked, session.Status)
}

func TestOrderLimitBanRevokesAccessAndManualEnableStartsANewWindow(t *testing.T) {
	db := setupManageUserTestDB(t)
	require.NoError(t, db.AutoMigrate(&model.PaymentOrderWindow{}, &model.TopUp{}, &model.Token{}))
	t.Setenv("LOG_SQL_DSN", "")
	require.NoError(t, model.InitLogDB())
	saved, err := common.Marshal(operation_setting.GetOrderLimit())
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, operation_setting.LoadOrderLimit(string(saved))) })
	require.NoError(t, operation_setting.LoadOrderLimit(`{"enabled":true,"window_minutes":10,"max_orders":5}`))

	server := miniredis.RunT(t)
	previousRDB := common.RDB
	common.RDB = redis.NewClient(&redis.Options{Addr: server.Addr(), MaxRetries: -1})
	common.RedisEnabled = true
	t.Cleanup(func() { _ = common.RDB.Close(); common.RDB = previousRDB })
	user := model.User{Username: "order-limit-user", Group: "default", Role: common.RoleCommonUser, Status: common.UserStatusEnabled, AuthVersion: 1}
	require.NoError(t, db.Create(&user).Error)
	bundle, err := service.CreateLoginSession(user.Id, "password", "127.0.0.1", "order limit test")
	require.NoError(t, err)
	identity, err := service.ParseAccessToken(bundle.AccessToken)
	require.NoError(t, err)
	const key = "orderlimitfixturekey"
	require.NoError(t, db.Create(&model.Token{UserId: user.Id, Key: key, Name: "fixture", Status: common.TokenStatusEnabled, ExpiredTime: -1, UnlimitedQuota: true}).Error)
	router := gin.New()
	router.GET("/api/usage/token", middleware.TokenAuthReadOnly(), func(c *gin.Context) { c.Status(http.StatusOK) })
	access := func() int {
		req := httptest.NewRequest(http.MethodGet, "/api/usage/token", nil)
		req.Header.Set("Authorization", "Bearer sk-"+key)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		return w.Code
	}
	require.Equal(t, http.StatusOK, access(), "prime the token and user caches")
	newOrder := func(i int) error {
		order := model.TopUp{UserId: user.Id, TradeNo: fmt.Sprintf("ORDERLIMIT%d", i), Amount: 1, Money: 1,
			CreateTime: common.GetTimestamp(), PaymentProvider: model.PaymentProviderEpay, PaymentMethod: "alipay", Status: common.TopUpStatusPending}
		return order.Insert()
	}
	for i := range 5 {
		require.NoError(t, newOrder(i))
	}
	require.Error(t, newOrder(5))
	assert.Equal(t, http.StatusForbidden, access(), "cached keys cannot use a disabled account")
	alreadyPaid, err := model.RechargeEpay("ORDERLIMIT0", "alipay", "127.0.0.1")
	require.NoError(t, err, "a previously created order can still settle")
	assert.False(t, alreadyPaid)
	_, _, err = service.ValidateLoginSession(identity)
	require.Error(t, err)
	operator, proof := manageUserProof(t, db, service.VerificationOperation{Scope: service.VerificationScopeAdminUserManage, Context: []byte(fmt.Sprintf(`{"user_id":%d,"action":"enable"}`, user.Id))})
	enabled := performVerifiedManageUserRequest(t, fmt.Sprintf(`{"id":%d,"action":"enable"}`, user.Id), operator, proof)
	require.Contains(t, enabled.Body.String(), `"success":true`)
	require.NoError(t, newOrder(6))
	assert.Equal(t, http.StatusOK, access())
	_, _, err = service.ValidateLoginSession(identity)
	assert.Error(t, err, "manual enable does not revive the pre-ban login session")
}

func TestManageUserDemoteAdvancesAuthVersionAndRevokesSessionsOnce(t *testing.T) {
	db := setupManageUserTestDB(t)
	previousMaster := common.IsMasterNode
	common.IsMasterNode = false
	t.Cleanup(func() { common.IsMasterNode = previousMaster })
	require.NoError(t, authz.Init(db))

	now := time.Now().Unix()
	user := model.User{
		Username: "managed-demote-user", Password: "password", Role: common.RoleAdminUser,
		Status: common.UserStatusEnabled, Group: "default", AuthVersion: 1,
	}
	require.NoError(t, db.Create(&user).Error)
	for _, sid := range []string{"managed-demote-session-one", "managed-demote-session-two"} {
		require.NoError(t, db.Create(&model.UserSession{
			SID: sid, UserID: user.Id, Version: 1, UserAuthVersion: 1,
			Status: model.UserSessionStatusActive, RefreshHash: "refresh-" + sid, LoginMethod: "password",
			LastActiveAt: now, ExpiresAt: now + 3600,
		}).Error)
	}

	sessionUpdateCount := 0
	require.NoError(t, db.Callback().Update().Before("gorm:update").Register("test:count_demote_session_updates", func(tx *gorm.DB) {
		if tx.Statement != nil && tx.Statement.Table == "user_sessions" {
			sessionUpdateCount++
		}
	}))

	identity, proof := manageUserProof(t, db, service.VerificationOperation{Scope: service.VerificationScopeAdminUserManage, Context: []byte(fmt.Sprintf(`{"user_id":%d,"action":"demote"}`, user.Id))})
	recorder := performVerifiedManageUserRequest(t, fmt.Sprintf(`{"id":%d,"action":"demote"}`, user.Id), identity, proof)
	assert.Equal(t, http.StatusOK, recorder.Code)
	assert.Contains(t, recorder.Body.String(), `"success":true`)

	var updated model.User
	require.NoError(t, db.First(&updated, user.Id).Error)
	assert.Equal(t, common.RoleCommonUser, updated.Role)
	assert.EqualValues(t, 2, updated.AuthVersion)
	var sessions []model.UserSession
	require.NoError(t, db.Where("user_id = ?", user.Id).Order("sid asc").Find(&sessions).Error)
	require.Len(t, sessions, 2)
	for _, session := range sessions {
		assert.Equal(t, model.UserSessionStatusRevoked, session.Status)
		assert.Equal(t, "admin_demote", session.RevokedReason)
	}
	assert.Equal(t, 1, sessionUpdateCount)
}

func TestManageUserDeleteReturnsImmediatelyAndUnknownActionFails(t *testing.T) {
	db := setupManageUserTestDB(t)
	deleted := model.User{
		Username: "managed-delete-user", Password: "password", Role: common.RoleCommonUser,
		Status: common.UserStatusEnabled, Group: "default", AuthVersion: 1, AffCode: "delete-aff",
	}
	require.NoError(t, db.Create(&deleted).Error)

	identity, proof := manageUserProof(t, db, service.VerificationOperation{Scope: service.VerificationScopeAdminUserDelete, Context: []byte(fmt.Sprintf(`{"user_id":%d}`, deleted.Id))})
	recorder := performVerifiedManageUserRequest(t, fmt.Sprintf(`{"id":%d,"action":"delete"}`, deleted.Id), identity, proof)
	assert.Contains(t, recorder.Body.String(), `"success":true`)
	var deletedCount int64
	require.NoError(t, db.Unscoped().Model(&model.User{}).Where("id = ? AND deleted_at IS NOT NULL", deleted.Id).Count(&deletedCount).Error)
	assert.EqualValues(t, 1, deletedCount)

	unchanged := model.User{
		Username: "managed-unknown-user", Password: "password", Role: common.RoleCommonUser,
		Status: common.UserStatusEnabled, Group: "default", AuthVersion: 1, AffCode: "unknown-aff",
	}
	require.NoError(t, db.Create(&unchanged).Error)
	recorder = performManageUserRequest(t, fmt.Sprintf(`{"id":%d,"action":"unknown"}`, unchanged.Id))
	assert.Contains(t, recorder.Body.String(), `"success":false`)
	require.NoError(t, db.First(&unchanged, unchanged.Id).Error)
	assert.EqualValues(t, 1, unchanged.AuthVersion)
	assert.Equal(t, common.UserStatusEnabled, unchanged.Status)
}

func createQuotaTestOperator(t *testing.T, db *gorm.DB, role int) model.User {
	t.Helper()
	if role == 0 {
		role = common.RoleRootUser
	}
	operator := model.User{Id: 9999, Username: "root-operator", Password: "root-operator-hash", Role: role, Status: common.UserStatusEnabled, AuthVersion: 1, AffCode: "root-operator-aff"}
	require.NoError(t, db.Create(&operator).Error)
	return operator
}

func TestManageUserQuotaRecordsTopupAndAudit(t *testing.T) {
	for _, tc := range []struct {
		name, mode, action, content string
		value, wantQuota            int
	}{
		{"add", "add", "user.quota_add", "Increased user quota by 500", 500, 1500},
		{"subtract", "subtract", "user.quota_subtract", "Decreased user quota by 500", 500, 500},
		{"override_up", "override", "user.quota_override", "Overrode user quota from 1000 to 1500", 1500, 1500},
		{"override_down", "override", "user.quota_override", "Overrode user quota from 1000 to 500", 500, 500},
		{"override_unchanged", "override", "user.quota_override", "Overrode user quota from 1000 to 1000", 1000, 1000},
		{"override_zero", "override", "user.quota_override", "Overrode user quota from 1000 to 0", 0, 0},
		{"override_negative", "override", "user.quota_override", "Overrode user quota from 1000 to -1", -1, -1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := setupManageUserTestDB(t)
			user := model.User{Username: "quota-owner", Role: common.RoleCommonUser, Quota: 1000, AffCode: "quota-owner-aff"}
			require.NoError(t, db.Create(&user).Error)
			createQuotaTestOperator(t, db, common.RoleRootUser)

			recorder := performManageUserRequest(t, fmt.Sprintf(`{"id":%d,"action":"add_quota","mode":%q,"value":%d}`, user.Id, tc.mode, tc.value))
			assert.Equal(t, http.StatusOK, recorder.Code)
			require.Contains(t, recorder.Body.String(), `"success":true`)
			require.NoError(t, db.First(&user, user.Id).Error)
			assert.Equal(t, tc.wantQuota, user.Quota)

			logs, total, err := model.GetAllLogs(model.LogFilter{Type: model.LogTypeTopup}, 0, 20)
			require.NoError(t, err)
			assert.EqualValues(t, 1, total)
			require.Len(t, logs, 1)
			assert.Equal(t, user.Id, logs[0].UserId)
			assert.Equal(t, user.Username, logs[0].Username)
			assert.Equal(t, tc.content, logs[0].Content)
			model.FormatAdminLogs(logs)
			var other model.AuditOther
			require.NoError(t, common.UnmarshalJsonStr(logs[0].Other, &other))
			assert.Equal(t, &model.AuditAdminInfo{AdminID: 9999, AdminUsername: "root-operator", AdminRole: common.RoleRootUser, AuthMethod: "session"}, other.AdminInfo)

			logs, total, err = model.GetUserLogs(user.Id, model.LogFilter{Type: model.LogTypeTopup}, 0, 20)
			require.NoError(t, err)
			assert.EqualValues(t, 1, total)
			require.Len(t, logs, 1)
			other = model.AuditOther{}
			require.NoError(t, common.UnmarshalJsonStr(logs[0].Other, &other))
			assert.Nil(t, other.AdminInfo)
			require.NotNil(t, other.Op)
			assert.Equal(t, tc.action, other.Op.Action)
			params, err := common.Marshal(other.Op.Params)
			require.NoError(t, err)
			expectedParams := model.AuditFields{"target_user_id": user.Id, "target_username": user.Username, "mode": tc.mode, "requested_quota": tc.value, "from": 1000, "to": tc.wantQuota}
			if tc.mode != "override" {
				expectedParams["quota"] = tc.value
			}
			expected, err := common.Marshal(expectedParams)
			require.NoError(t, err)
			assert.JSONEq(t, string(expected), string(params))
			assert.Equal(t, "quota-test-request", logs[0].RequestId)
			assert.Empty(t, logs[0].Ip, "recipient logs must not disclose the administrator IP")

			logs, total, err = model.GetUserLogs(9999, model.LogFilter{Type: model.LogTypeTopup}, 0, 20)
			require.NoError(t, err)
			assert.Zero(t, total)
			assert.Empty(t, logs)
			var audits []model.AuditLog
			require.NoError(t, model.LOG_DB.Find(&audits).Error)
			require.Len(t, audits, 1)
			assert.Equal(t, 9999, audits[0].UserId)
			assert.Equal(t, "root-operator", audits[0].Username)
			assert.Equal(t, tc.action, audits[0].Action)
			assert.True(t, audits[0].Success)
			params, err = common.Marshal(audits[0].Other.Op.Params)
			require.NoError(t, err)
			assert.JSONEq(t, string(expected), string(params))
			assert.Equal(t, "quota-test-request", audits[0].RequestId)
		})
	}
}

func TestManageUserQuotaFailuresDoNotRecordTopup(t *testing.T) {
	for _, tc := range []struct {
		name, mode string
		value      int
		failUpdate bool
	}{
		{"zero_add", "add", 0, false},
		{"negative_subtract", "subtract", -1, false},
		{"invalid_mode", "invalid", 500, false},
		{"add_update_error", "add", 500, true},
		{"subtract_update_error", "subtract", 500, true},
		{"override_update_error", "override", 500, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := setupManageUserTestDB(t)
			createQuotaTestOperator(t, db, common.RoleRootUser)
			user := model.User{Username: "quota-owner", Role: common.RoleCommonUser, Quota: 1000}
			require.NoError(t, db.Create(&user).Error)
			if tc.failUpdate {
				require.NoError(t, db.Callback().Update().Before("gorm:update").Register("test:fail_quota_update", func(tx *gorm.DB) {
					if tx.Statement.Table == "users" {
						tx.AddError(errors.New("quota update unavailable"))
					}
				}))
			}
			recorder := performManageUserRequest(t, fmt.Sprintf(`{"id":%d,"action":"add_quota","mode":%q,"value":%d}`, user.Id, tc.mode, tc.value))
			assert.Contains(t, recorder.Body.String(), `"success":false`)
			require.NoError(t, db.First(&user, user.Id).Error)
			assert.Equal(t, 1000, user.Quota)
			var logCount, auditCount int64
			require.NoError(t, model.LOG_DB.Model(&model.Log{}).Count(&logCount).Error)
			require.NoError(t, model.LOG_DB.Model(&model.AuditLog{}).Count(&auditCount).Error)
			assert.Zero(t, logCount)
			assert.EqualValues(t, 1, auditCount)
			var audit model.AuditLog
			require.NoError(t, model.LOG_DB.First(&audit).Error)
			assert.False(t, audit.Success)
			params, err := common.Marshal(audit.Other.Op.Params)
			require.NoError(t, err)
			assert.NotContains(t, string(params), `"from"`)
			assert.NotContains(t, string(params), `"to"`)
			assert.NotContains(t, string(params), `"target_username"`)
			assert.NotContains(t, string(params), "quota update unavailable")
			reason := "invalid_parameters"
			if tc.failUpdate {
				reason = "database_error"
			}
			assert.Contains(t, string(params), `"failure_reason":"`+reason+`"`)
			assert.Contains(t, string(params), fmt.Sprintf(`"requested_quota":%d`, tc.value))
		})
	}
}

func TestManageUserQuotaLogFailureKeepsSuccessfulAdjustment(t *testing.T) {
	for _, failedTable := range []string{"logs", "audit_logs"} {
		t.Run(failedTable, func(t *testing.T) {
			db := setupManageUserTestDB(t)
			createQuotaTestOperator(t, db, common.RoleRootUser)
			user := model.User{Username: "quota-owner", Role: common.RoleCommonUser, Quota: 1000}
			require.NoError(t, db.Create(&user).Error)
			require.NoError(t, model.LOG_DB.Callback().Create().Before("gorm:create").Register("test:fail_quota_log", func(tx *gorm.DB) {
				if tx.Statement.Table == failedTable {
					tx.AddError(errors.New("quota log unavailable"))
				}
			}))
			recorder := performManageUserRequest(t, fmt.Sprintf(`{"id":%d,"action":"add_quota","mode":"add","value":500}`, user.Id))
			assert.Contains(t, recorder.Body.String(), `"success":true`)
			require.NoError(t, db.First(&user, user.Id).Error)
			assert.Equal(t, 1500, user.Quota)
			var logCount, auditCount int64
			require.NoError(t, model.LOG_DB.Model(&model.Log{}).Count(&logCount).Error)
			require.NoError(t, model.LOG_DB.Model(&model.AuditLog{}).Count(&auditCount).Error)
			if failedTable == "logs" {
				assert.Zero(t, logCount)
				assert.EqualValues(t, 1, auditCount)
			} else {
				assert.EqualValues(t, 1, logCount)
				assert.Zero(t, auditCount)
			}
		})
	}
}

func TestManageUserQuotaTargetsAndWalletBounds(t *testing.T) {
	for _, tc := range []struct {
		name, mode, reason                                string
		before, value, targetID, targetRole, operatorRole int
		deleted, failRead                                 bool
	}{
		{name: "zero_id", mode: "add", value: 1, reason: "invalid_parameters"},
		{name: "negative_id", mode: "subtract", value: 1, targetID: -1, reason: "invalid_parameters"},
		{name: "missing", mode: "override", value: 1, targetID: 12345, reason: "target_not_found"},
		{name: "deleted", mode: "add", value: 1, targetID: 1, deleted: true, reason: "target_not_found"},
		{name: "peer_admin", mode: "add", value: 1, targetID: 1, targetRole: common.RoleAdminUser, operatorRole: common.RoleAdminUser, reason: "permission_denied"},
		{name: "higher_role", mode: "override", value: 1, targetID: 1, targetRole: common.RoleRootUser, operatorRole: common.RoleAdminUser, reason: "permission_denied"},
		{name: "read_error", mode: "add", value: 1, targetID: 1, failRead: true, reason: "database_error"},
		{name: "add_overflow", mode: "add", before: common.MaxWalletQuota, value: 1, targetID: 1, reason: "quota_limit_exceeded"},
		{name: "subtract_underflow", mode: "subtract", before: -common.MaxWalletQuota, value: 1, targetID: 1, reason: "quota_limit_exceeded"},
		{name: "oversized_add", mode: "add", value: common.MaxWalletQuota + 1, targetID: 1, reason: "quota_limit_exceeded"},
		{name: "oversized_subtract", mode: "subtract", value: common.MaxWalletQuota + 1, targetID: 1, reason: "quota_limit_exceeded"},
		{name: "oversized_override", mode: "override", value: -common.MaxWalletQuota - 1, targetID: 1, reason: "quota_limit_exceeded"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := setupManageUserTestDB(t)
			createQuotaTestOperator(t, db, tc.operatorRole)
			user := model.User{Id: 1, Username: "private-target-name", Role: tc.targetRole, Quota: tc.before}
			require.NoError(t, db.Create(&user).Error)
			if tc.deleted {
				require.NoError(t, db.Delete(&user).Error)
			}
			if tc.failRead {
				require.NoError(t, db.Callback().Query().Before("gorm:query").Register("test:quota_read_error", func(tx *gorm.DB) {
					if tx.Statement.Table == "users" && len(tx.Statement.Selects) == 0 {
						tx.AddError(errors.New("private database error"))
					}
				}))
			}
			recorder := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(recorder)
			c.Request = httptest.NewRequest(http.MethodPost, "/api/user/manage", strings.NewReader(fmt.Sprintf(`{"id":%d,"action":"add_quota","mode":%q,"value":%d}`, tc.targetID, tc.mode, tc.value)))
			role := tc.operatorRole
			if role == 0 {
				role = common.RoleRootUser
			}
			c.Set("id", 9999)
			c.Set("role", role)
			ManageUser(c)
			require.Contains(t, recorder.Body.String(), `"success":false`)
			if tc.failRead {
				require.NoError(t, db.Callback().Query().Remove("test:quota_read_error"))
			}
			require.NoError(t, db.Unscoped().First(&user, user.Id).Error)
			assert.Equal(t, tc.before, user.Quota)
			var audits []model.AuditLog
			require.NoError(t, model.LOG_DB.Find(&audits).Error)
			require.Len(t, audits, 1)
			assert.False(t, audits[0].Success)
			params, err := common.Marshal(audits[0].Other.Op.Params)
			require.NoError(t, err)
			expected, err := common.Marshal(model.AuditFields{"target_user_id": tc.targetID, "mode": tc.mode, "requested_quota": tc.value, "failure_reason": tc.reason})
			require.NoError(t, err)
			assert.JSONEq(t, string(expected), string(params))
			assert.NotContains(t, audits[0].Content, user.Username)
			var count int64
			require.NoError(t, model.LOG_DB.Model(&model.Log{}).Count(&count).Error)
			assert.Zero(t, count)
		})
	}
}

func TestManageUserQuotaMiddlewareKeepsOneOperationPerRequest(t *testing.T) {
	db := setupManageUserTestDB(t)
	suffix, err := common.GenerateRandomCharsKey(43)
	require.NoError(t, err)
	pat := model.AccessTokenPrefix + suffix
	operator := model.User{Id: 9999, Username: "root-operator", Role: common.RoleRootUser, Status: common.UserStatusEnabled, AuthVersion: 1, Quota: 1000}
	require.NoError(t, db.Create(&operator).Error)
	token := model.UserAccessToken{Name: "quota-audit", TokenHash: model.AccessTokenFingerprint(pat), TokenHint: model.AccessTokenHint(pat)}
	require.NoError(t, token.SetScopes([]string{"user:write"}))
	require.NoError(t, model.CreateUserAccessToken(operator.Id, &token, service.AccessTokenMaxPerUser))
	router := gin.New()
	router.Use(middleware.RequestId(), middleware.AccessTokenAudit())
	router.POST("/api/user/manage", middleware.AdminAuth(), ManageUser)
	for _, tc := range []struct {
		body, action string
		success      bool
	}{
		{`{"id":9999,"action":"add_quota","mode":"add","value":100}`, "user.quota_add", true},
		{`{"id":9999,"action":"add_quota","mode":"subtract","value":0}`, "user.quota_subtract", false},
		{`{"id":9999,"action":"add_quota","mode":"invalid","value":1}`, "generic", false},
		{`{"id":`, "generic", false},
	} {
		recorder := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodPost, "/api/user/manage", strings.NewReader(tc.body))
		request.Header.Set("Authorization", "Bearer "+pat)
		request.Header.Set("Content-Type", "application/json")
		router.ServeHTTP(recorder, request)
		assert.Equal(t, http.StatusOK, recorder.Code)
		assert.Contains(t, recorder.Body.String(), fmt.Sprintf(`"success":%t`, tc.success))
		requestID := recorder.Header().Get(common.RequestIdKey)
		require.NotEmpty(t, requestID)
		var audits []model.AuditLog
		require.NoError(t, model.LOG_DB.Where("request_id = ?", requestID).Find(&audits).Error)
		require.Len(t, audits, 2, "one operation audit and one PAT request audit")
		for _, audit := range audits {
			assert.Equal(t, tc.success, audit.Success)
			if audit.Category != model.AuditCategoryOperation {
				continue
			}
			assert.Equal(t, tc.action, audit.Action)
			assert.Equal(t, operator.Id, audit.UserId)
			assert.Equal(t, "/api/user/manage", audit.Route)
			if tc.success {
				params, err := common.Marshal(audit.Other.Op.Params)
				require.NoError(t, err)
				assert.Contains(t, string(params), `"target_user_id":9999`)
				assert.Contains(t, string(params), `"target_username":"root-operator"`)
			}
		}
		var count int64
		require.NoError(t, model.LOG_DB.Model(&model.Log{}).Where("request_id = ?", requestID).Count(&count).Error)
		if tc.success {
			assert.EqualValues(t, 1, count)
		} else {
			assert.Zero(t, count)
		}
	}
	require.NoError(t, db.First(&operator, operator.Id).Error)
	assert.Equal(t, 1100, operator.Quota)
}

func TestManageUserQuotaConcurrentSnapshots(t *testing.T) {
	db := setupManageUserTestDB(t)
	user := model.User{Username: "concurrent-quota", Quota: 1000}
	require.NoError(t, db.Create(&user).Error)
	var ready sync.WaitGroup
	ready.Add(2)
	release := make(chan struct{})
	require.NoError(t, db.Callback().Query().Before("gorm:query").Register("test:concurrent_quota_start", func(tx *gorm.DB) {
		if tx.Statement.Table == "users" {
			ready.Done()
			<-release
		}
	}))
	type result struct {
		adjustment *model.UserQuotaAdjustment
		err        error
		value      int
	}
	results := make(chan result, 2)
	for _, value := range []int{10, 20} {
		go func(value int) {
			adjustment, err := model.AdjustUserQuota(user.Id, 9999, common.RoleRootUser, "add", value)
			results <- result{adjustment, err, value}
		}(value)
	}
	ready.Wait()
	close(release)
	var committed []model.UserQuotaAdjustment
	for range 2 {
		result := <-results
		if result.err != nil {
			require.True(t, common.UsingMainDatabase(common.DatabaseTypeSQLite), "row-locking databases must serialize both adjustments: %v", result.err)
			assert.Contains(t, strings.ToLower(result.err.Error()), "locked")
			assert.Nil(t, result.adjustment)
			continue
		}
		require.NotNil(t, result.adjustment)
		assert.Equal(t, result.value, result.adjustment.After-result.adjustment.Before)
		committed = append(committed, *result.adjustment)
	}
	require.NoError(t, db.Callback().Query().Remove("test:concurrent_quota_start"))
	require.NotEmpty(t, committed)
	sort.Slice(committed, func(i, j int) bool { return committed[i].Before < committed[j].Before })
	balance := 1000
	for _, adjustment := range committed {
		assert.Equal(t, balance, adjustment.Before)
		balance = adjustment.After
	}
	require.NoError(t, db.First(&user, user.Id).Error)
	assert.Equal(t, balance, user.Quota)
}

func TestManageUserQuotaCacheUsesCommittedIntegerDifference(t *testing.T) {
	for _, tc := range []struct {
		name, mode                               string
		before, cached, value, after, wantCached int
		failUpdate, failCache, missingCache      bool
	}{
		{name: "add_preserves_reservations", mode: "add", before: 1000, cached: 900, value: 500, after: 1500, wantCached: 1400},
		{name: "subtract_preserves_reservations", mode: "subtract", before: 1000, cached: 900, value: 500, after: 500, wantCached: 400},
		{name: "override_preserves_reservations", mode: "override", before: 1000, cached: 900, value: 2000, after: 2000, wantCached: 1900},
		{name: "large_odd_difference", mode: "override", before: common.MaxWalletQuota - 1, cached: common.MaxWalletQuota - 1, value: -common.MaxWalletQuota, after: -common.MaxWalletQuota, wantCached: -common.MaxWalletQuota},
		{name: "rollback_does_not_change_cache", mode: "subtract", before: 1000, cached: 900, value: 500, after: 1000, wantCached: 900, failUpdate: true},
		{name: "cache_error_keeps_committed_change", mode: "add", before: 1000, value: 500, after: 1500, failCache: true},
		{name: "missing_cache_is_not_partially_created", mode: "add", before: 1000, value: 500, after: 1500, missingCache: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := setupManageUserTestDB(t)
			operator := createQuotaTestOperator(t, db, common.RoleRootUser)
			server := miniredis.RunT(t)
			oldRDB := common.RDB
			common.RDB = redis.NewClient(&redis.Options{Addr: server.Addr(), MaxRetries: -1})
			common.RedisEnabled = true
			t.Cleanup(func() { _ = common.RDB.Close(); common.RDB = oldRDB })
			user := model.User{Username: "cached-quota", Quota: tc.before, AuthVersion: 1}
			require.NoError(t, db.Create(&user).Error)
			cache, err := model.GetUserCache(user.Id)
			require.NoError(t, err)
			assert.Equal(t, tc.before, cache.Quota)
			_, err = model.GetUserCache(operator.Id)
			require.NoError(t, err)
			keys := server.Keys()
			var quotaKey string
			for _, key := range keys {
				if server.HGet(key, "Id") == strconv.Itoa(user.Id) && server.HGet(key, "Quota") != "" {
					quotaKey = key
					break
				}
			}
			require.NotEmpty(t, quotaKey)
			server.HSet(quotaKey, "Quota", strconv.Itoa(tc.cached))
			if tc.missingCache {
				server.Del(quotaKey)
			}
			if tc.failCache {
				server.SetError("ERR quota cache unavailable")
			}
			if tc.failUpdate {
				require.NoError(t, db.Callback().Update().After("gorm:update").Register("test:cache_quota_rollback", func(tx *gorm.DB) {
					if tx.Statement.Table == "users" {
						tx.AddError(errors.New("quota rollback"))
					}
				}))
			}
			recorder := performManageUserRequest(t, fmt.Sprintf(`{"id":%d,"action":"add_quota","mode":%q,"value":%d}`, user.Id, tc.mode, tc.value))
			assert.Contains(t, recorder.Body.String(), fmt.Sprintf(`"success":%t`, !tc.failUpdate))
			require.NoError(t, db.First(&user, user.Id).Error)
			assert.Equal(t, tc.after, user.Quota)
			if tc.missingCache {
				// Log username lookup may hydrate the whole user after commit.
				if server.Exists(quotaKey) {
					assert.Equal(t, strconv.Itoa(user.Id), server.HGet(quotaKey, "Id"))
					assert.NotEmpty(t, server.HGet(quotaKey, "CacheSchema"))
					assert.Equal(t, strconv.Itoa(tc.after), server.HGet(quotaKey, "Quota"))
				}
			} else if !tc.failCache {
				assert.Equal(t, strconv.Itoa(tc.wantCached), server.HGet(quotaKey, "Quota"))
			}
		})
	}
}

// Saving notification settings starts from what the user stored: fields the
// form does not manage stay, and switches an older client leaves out keep
// their stored values. Only administrators change the channel and upstream
// switches, and a threshold of 0 means the site default.
func TestUpdateUserSettingKeepsWhatTheRequestLeavesOut(t *testing.T) {
	on, off := true, false
	stored := dto.UserSetting{
		NotifyType:                       dto.NotifyTypeBark,
		BarkUrl:                          "https://api.day.app/key/{{title}}/{{content}}",
		QuotaWarningThreshold:            500000,
		QuotaWarningEnabled:              &off,
		ChannelNotifyEnabled:             &on,
		UpstreamModelUpdateNotifyEnabled: true,
		Language:                         "zhCN",
		SidebarModules:                   `{"chat":{"enabled":true}}`,
		BillingPreference:                "wallet_only",
	}
	kept := func(setting dto.UserSetting) dto.UserSetting {
		setting.Language, setting.SidebarModules, setting.BillingPreference = stored.Language, stored.SidebarModules, stored.BillingPreference
		return setting
	}
	switchesChanged := `{"notify_type":"email","quota_warning_threshold":0,"quota_warning_enabled":true,"channel_notify_enabled":false,"upstream_model_update_notify_enabled":false}`
	for _, tc := range []struct {
		name        string
		role        int
		body        string
		wantSuccess bool
		want        dto.UserSetting
	}{
		{
			name:        "older client without the new switches",
			role:        common.RoleAdminUser,
			body:        `{"notify_type":"webhook","quota_warning_threshold":2000,"webhook_url":"https://example.com/hook","webhook_secret":"hook-secret","accept_unset_model_ratio_model":true,"record_ip_log":true}`,
			wantSuccess: true,
			want: kept(dto.UserSetting{
				NotifyType: dto.NotifyTypeWebhook, WebhookUrl: "https://example.com/hook", WebhookSecret: "hook-secret",
				QuotaWarningThreshold: 2000, QuotaWarningEnabled: &off, ChannelNotifyEnabled: &on, UpstreamModelUpdateNotifyEnabled: true,
				AcceptUnsetRatioModel: true, RecordIpLog: true,
			}),
		},
		{
			name:        "administrator changes the switches and uses the site default threshold",
			role:        common.RoleAdminUser,
			body:        switchesChanged,
			wantSuccess: true,
			want:        kept(dto.UserSetting{NotifyType: dto.NotifyTypeEmail, QuotaWarningEnabled: &on, ChannelNotifyEnabled: &off}),
		},
		{
			name:        "user cannot change the administrator switches",
			role:        common.RoleCommonUser,
			body:        switchesChanged,
			wantSuccess: true,
			want:        kept(dto.UserSetting{NotifyType: dto.NotifyTypeEmail, QuotaWarningEnabled: &on, ChannelNotifyEnabled: &on, UpstreamModelUpdateNotifyEnabled: true}),
		},
		{
			name: "negative threshold",
			role: common.RoleCommonUser,
			body: `{"notify_type":"email","quota_warning_threshold":-1}`,
			want: stored,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := setupManageUserTestDB(t)
			setting, err := common.Marshal(stored)
			require.NoError(t, err)
			user := model.User{Username: "setting-owner", Role: tc.role, Status: common.UserStatusEnabled, AffCode: "setting-owner-aff", Setting: string(setting)}
			require.NoError(t, db.Create(&user).Error)

			recorder := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(recorder)
			c.Request = httptest.NewRequest(http.MethodPut, "/api/user/setting", strings.NewReader(tc.body))
			c.Request.Header.Set("Content-Type", "application/json")
			c.Set("id", user.Id)
			UpdateUserSetting(c)

			assert.Contains(t, recorder.Body.String(), fmt.Sprintf(`"success":%t`, tc.wantSuccess))
			require.NoError(t, db.First(&user, user.Id).Error)
			assert.Equal(t, tc.want, user.GetSetting())
		})
	}
}
