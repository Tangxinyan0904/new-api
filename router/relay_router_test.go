package router

import (
	"bytes"
	"fmt"
	stdimage "image"
	"image/png"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/pkg/jsplugin"
	"github.com/QuantumNous/new-api/plugins"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting"
	"github.com/QuantumNous/new-api/setting/ratio_setting"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestImageStudioUsesSessionGroupAndWallet(t *testing.T) {
	h := newRelayHarness(t)
	require.NoError(t, model.DB.AutoMigrate(&model.UserSession{}))
	const group = "VIP生图"
	const banana = "google/banana-preview"
	usable, ratios, prices := setting.UserUsableGroups2JSONString(), ratio_setting.GroupRatio2JSONString(), ratio_setting.ModelPrice2JSONString()
	t.Cleanup(func() {
		require.NoError(t, setting.UpdateUserUsableGroupsByJSONString(usable))
		require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(ratios))
		require.NoError(t, ratio_setting.UpdateModelPriceByJSONString(prices))
	})
	require.NoError(t, setting.UpdateUserUsableGroupsByJSONString(`{"VIP生图":"Studio","default":"Default"}`))
	require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(`{"VIP生图":2,"default":1}`))
	require.NoError(t, ratio_setting.UpdateModelPriceByJSONString(`{"gpt-image-1":0.01,"google/banana-preview":0.01}`))
	require.NoError(t, model.DB.Model(&model.User{}).Where("id = ?", h.userID).Updates(map[string]any{"auth_version": 1, "role": common.RoleCommonUser}).Error)
	bundle, err := service.CreateLoginSession(h.userID, "password", "127.0.0.1", "image-studio-test")
	require.NoError(t, err)
	suffix, err := common.GenerateRandomCharsKey(43)
	require.NoError(t, err)
	personalKey := model.AccessTokenPrefix + suffix
	personalToken := model.UserAccessToken{Name: "studio-test", TokenHash: model.AccessTokenFingerprint(personalKey), TokenHint: model.AccessTokenHint(personalKey)}
	require.NoError(t, personalToken.SetScopes([]string{"profile:read"}))
	require.NoError(t, model.CreateUserAccessToken(h.userID, &personalToken, service.AccessTokenMaxPerUser))
	gpt := h.newChannel(constant.ChannelTypeOpenAI, "image-upstream-token")
	gpt.Group, gpt.Models = group, "gpt-image-1,nano-banana-3,seedream-5.5"
	h.install(t, gpt)
	gemini := h.newChannel(constant.ChannelTypeGemini, "gemini-upstream-token")
	gemini.Group, gemini.Models = group, banana
	require.NoError(t, gemini.Insert())
	model.InitChannelCache()
	h.upstream.respond = func(w http.ResponseWriter, _ int, request capturedRequest) {
		w.Header().Set("Content-Type", "application/json")
		if strings.Contains(request.URL, ":generateContent") {
			_, _ = io.WriteString(w, `{"candidates":[{"finishReason":"STOP","content":{"role":"model","parts":[{"inlineData":{"mimeType":"image/png","data":"aW1hZ2U="}}]}}],"usageMetadata":{"promptTokenCount":200,"candidatesTokenCount":300,"totalTokenCount":500}}`)
			return
		}
		_, _ = io.WriteString(w, `{"created":1730000000,"data":[{"b64_json":"aW1hZ2U="}]}`)
	}
	const image = "/pg/images/generations"
	const geminiPath = "/pg/models/google%2Fbanana-preview:generateContent"
	const openAIBody = `{"model":"gpt-image-1","prompt":"a cat","n":1,"output_format":"jpeg","output_compression":0,"parameters":{"n":999}}`
	const geminiBody = `{"contents":[{"role":"user","parts":[{"text":"a cat"}]}],"generationConfig":{"responseModalities":["TEXT","IMAGE"],"imageConfig":{"imageSize":"1K","aspectRatio":"1:1"}}}`
	send := func(path, group, bearer, body string) (int, string) {
		req, err := http.NewRequest(http.MethodPost, h.gateway.URL+path+"?group="+url.QueryEscape(group), strings.NewReader(body))
		require.NoError(t, err)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Cookie", "session=private-browser-cookie")
		if bearer != "" {
			req.Header.Set("Authorization", "Bearer "+bearer)
		}
		resp, err := h.gateway.Client().Do(req)
		require.NoError(t, err)
		defer resp.Body.Close()
		data, err := io.ReadAll(resp.Body)
		require.NoError(t, err)
		h.waitIdle(t)
		return resp.StatusCode, string(data)
	}
	for _, tc := range []struct {
		name, path, group, token, body string
		status                         int
	}{
		{"anonymous", image, group, "", openAIBody, 401},
		{"personal token", image, group, personalKey, openAIBody, 403},
		{"edit requires session", "/pg/images/edits", group, personalKey, openAIBody, 403},
		{"anonymous edit", "/pg/images/edits", group, "", openAIBody, 401},
		{"non-image group", image, "default", bundle.AccessToken, openAIBody, 403},
		{"unauthorized image group", image, "Hidden生图", bundle.AccessToken, openAIBody, 403},
		{"disabled model", image, group, bundle.AccessToken, `{"model":"unavailable","prompt":"a cat"}`, 403},
		{"incorrect protocol", image, group, bundle.AccessToken, `{"model":"google/banana-preview","prompt":"a cat"}`, 400},
		{"over-budget count", image, group, bundle.AccessToken, `{"model":"gpt-image-1","prompt":"a cat","n":11}`, 400},
		{"over-budget dimensions", image, group, bundle.AccessToken, `{"model":"gpt-image-1","prompt":"a cat","size":"9999x9999"}`, 400},
		{"Seedream invalid resolution", image, group, bundle.AccessToken, `{"model":"seedream-5.5","prompt":"a cat","size":"8K"}`, 400},
		{"Seedream invalid seed", image, group, bundle.AccessToken, `{"model":"seedream-5.5","prompt":"a cat","seed":2147483648}`, 400},
		{"Banana invalid protocol", "/pg/models/nano-banana-3:generateContent", group, bundle.AccessToken, geminiBody, 400},
		{"Banana unsupported count", image, group, bundle.AccessToken, `{"model":"nano-banana-3","prompt":"a cat","n":2}`, 400},
		{"Banana upscale without image", image, group, bundle.AccessToken, `{"model":"nano-banana-3","prompt":"a cat","task":"upscale"}`, 400},
		{"opaque only JPEG", image, group, bundle.AccessToken, `{"model":"nano-banana-3","prompt":"a cat","background":"transparent","output_format":"jpeg"}`, 400},
		{"text-only Gemini", geminiPath, group, bundle.AccessToken, `{"contents":[{"parts":[{"text":"hello"}]}],"generationConfig":{"responseModalities":["TEXT"]}}`, 400},
	} {
		t.Run(tc.name, func(t *testing.T) {
			status, body := send(tc.path, tc.group, tc.token, tc.body)
			assert.Equal(t, tc.status, status, body)
		})
	}
	require.Empty(t, h.upstream.captured())
	var user model.User
	require.NoError(t, model.DB.First(&user, h.userID).Error)
	for _, tc := range []struct{ path, body string }{{image, openAIBody}, {geminiPath, geminiBody}} {
		before := user.Quota
		status, body := send(tc.path, group, bundle.AccessToken, tc.body)
		require.Equal(t, 200, status, body)
		assert.Contains(t, body, "aW1hZ2U=")
		require.NoError(t, model.DB.First(&user, h.userID).Error)
		assert.Equal(t, 10000, before-user.Quota, "0.01 USD per image at the selected group ratio of 2")
		var entry model.Log
		require.NoError(t, model.LOG_DB.Where("user_id = ? AND type = ?", h.userID, model.LogTypeConsume).Order("id DESC").First(&entry).Error)
		assert.Equal(t, group, entry.Group)
		assert.Zero(t, entry.TokenId)
	}
	reqs := h.upstream.captured()
	require.Len(t, reqs, 2)
	assert.Equal(t, "/v1/images/generations", reqs[0].URL)
	assert.JSONEq(t, `{"model":"gpt-image-1","prompt":"a cat","n":1,"output_format":"jpeg","output_compression":0,"quality":"auto"}`, reqs[0].Body)
	assert.Contains(t, reqs[1].URL, banana+":generateContent")
	for _, req := range reqs {
		assert.NotContains(t, req.URL, "group=")
		assert.Empty(t, req.Header.Get("Cookie"))
		assert.NotEqual(t, "Bearer "+bundle.AccessToken, req.Header.Get("Authorization"))
	}
	for _, tc := range []struct {
		payload string
		quota   int
	}{
		{`{"model":"nano-banana-3","prompt":"moon","n":1,"size":"8K","aspect_ratio":"8:1","web_search":false,"image_search":true,"thinking_level":"high"}`, 340200},
		{`{"model":"seedream-5.5","prompt":"sky","n":1,"size":"1.5K","aspect_ratio":"3:4","seed":0,"optimize_prompt":false,"watermark":false}`, 20000},
	} {
		before := user.Quota
		status, body := send(image, group, bundle.AccessToken, tc.payload)
		require.Equal(t, http.StatusOK, status, body)
		captured := h.upstream.captured()
		got := captured[len(captured)-1]
		assert.Equal(t, "/v1/images/generations", got.URL)
		assert.JSONEq(t, tc.payload, got.Body)
		require.NoError(t, model.DB.First(&user, h.userID).Error)
		assert.Equal(t, tc.quota, before-user.Quota)
	}
	t.Run("edits use the session wallet and only forward validated reference files", func(t *testing.T) {
		var pngData bytes.Buffer
		require.NoError(t, png.Encode(&pngData, stdimage.NewRGBA(stdimage.Rect(0, 0, 2, 2))))
		sendEdit := func(modelName string, data []byte, count int) (int, string) {
			var b bytes.Buffer
			form := multipart.NewWriter(&b)
			for k, v := range map[string]string{"model": modelName, "prompt": "before and after", "size": "2K", "aspect_ratio": "16:9", "seed": "0", "watermark": "false", "base_url": "https://ignored.invalid", "parameters": "private", "images": "ignored"} {
				require.NoError(t, form.WriteField(k, v))
			}
			for range count {
				file, err := form.CreateFormFile("image[]", "private.png")
				require.NoError(t, err)
				_, err = file.Write(data)
				require.NoError(t, err)
			}
			require.NoError(t, form.Close())
			req, err := http.NewRequest("POST", h.gateway.URL+"/pg/images/edits?group="+url.QueryEscape(group), &b)
			require.NoError(t, err)
			req.Header.Set("Content-Type", form.FormDataContentType())
			req.Header.Set("Authorization", "Bearer "+bundle.AccessToken)
			resp, err := h.gateway.Client().Do(req)
			require.NoError(t, err)
			defer resp.Body.Close()
			reply, err := io.ReadAll(resp.Body)
			require.NoError(t, err)
			h.waitIdle(t)
			return resp.StatusCode, string(reply)
		}
		before := user.Quota
		calls := len(h.upstream.captured())
		for _, bad := range []struct {
			name  string
			data  []byte
			count int
		}{
			{"seedream-5.5", []byte("invalid file"), 1}, {"seedream-5.5", pngData.Bytes(), 11}, {"seedream-5.5", nil, 0}, {"gpt-image-1", pngData.Bytes(), 1},
		} {
			status, _ := sendEdit(bad.name, bad.data, bad.count)
			assert.Equal(t, http.StatusBadRequest, status)
		}
		require.Len(t, h.upstream.captured(), calls)
		status, reply := sendEdit("seedream-5.5", pngData.Bytes(), 2)
		require.Equal(t, http.StatusOK, status, reply)
		require.Len(t, h.upstream.captured(), calls+1)
		req := h.upstream.captured()[calls]
		assert.Equal(t, "/v1/images/edits", req.URL)
		assert.NotContains(t, req.Body, "private")
		assert.NotContains(t, req.Body, "ignored")
		received := httptest.NewRequest("POST", req.URL, strings.NewReader(req.Body))
		received.Header = req.Header
		require.NoError(t, received.ParseMultipartForm(1<<20))
		defer received.MultipartForm.RemoveAll()
		require.Len(t, received.MultipartForm.File["image[]"], 2)
		assert.Equal(t, "0", received.FormValue("seed"))
		assert.Equal(t, "false", received.FormValue("watermark"))
		assert.Equal(t, "16:9", received.FormValue("aspect_ratio"))
		require.NoError(t, model.DB.First(&user, h.userID).Error)
		assert.Equal(t, 35000, before-user.Quota)
	})
	t.Run("missing outputs refund the hold and a balance below the 8K tier blocks sending", func(t *testing.T) {
		const payload = `{"model":"nano-banana-3","prompt":"night","size":"8K"}`
		calls := len(h.upstream.captured())
		before := user.Quota
		h.upstream.respond = func(w http.ResponseWriter, _ int, _ capturedRequest) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"data":[{"revised_prompt":"no image"}]}`)
		}
		status, reply := send(image, group, bundle.AccessToken, payload)
		assert.NotEqual(t, http.StatusOK, status, reply)
		assert.Len(t, h.upstream.captured(), calls+1)
		require.NoError(t, model.DB.First(&user, h.userID).Error)
		assert.Equal(t, before, user.Quota)
		require.NoError(t, model.DecreaseUserQuota(h.userID, user.Quota-340199, true))
		status, reply = send(image, group, bundle.AccessToken, payload)
		assert.NotEqual(t, http.StatusOK, status, reply)
		assert.Len(t, h.upstream.captured(), calls+1)
		require.NoError(t, model.DB.First(&user, h.userID).Error)
		assert.Equal(t, 340199, user.Quota)
	})
	beforeReject := len(h.upstream.captured())
	require.NoError(t, model.DecreaseUserQuota(h.userID, user.Quota, true))
	status, failure := send(image, group, bundle.AccessToken, openAIBody)
	require.NotEqual(t, http.StatusOK, status, failure)
	assert.Len(t, h.upstream.captured(), beforeReject, "insufficient funding cannot start an upstream generation")
}

func TestListModelsSupportsOpenAIAndGeminiAuthentication(t *testing.T) {
	setupRelayRouterTestDB(t)

	user := model.User{
		Username: "models-user",
		Status:   common.UserStatusEnabled,
		Group:    "default",
		Quota:    100,
	}
	require.NoError(t, model.DB.Create(&user).Error)
	require.NoError(t, model.DB.Create(&model.Token{
		UserId:         user.Id,
		Key:            "modelstestkey",
		Status:         common.TokenStatusEnabled,
		ExpiredTime:    -1,
		UnlimitedQuota: true,
	}).Error)

	engine := gin.New()
	SetRelayRouter(engine)

	tests := []struct {
		name           string
		path           string
		headerName     string
		expectedObject string
		expectedField  string
	}{
		{
			name:           "OpenAI bearer token",
			path:           "/v1/models",
			headerName:     "Authorization",
			expectedObject: "list",
			expectedField:  "data",
		},
		{
			name:          "Gemini API key header",
			path:          "/v1/models",
			headerName:    "x-goog-api-key",
			expectedField: "models",
		},
		{
			name:          "Gemini API key query",
			path:          "/v1/models?key=modelstestkey",
			expectedField: "models",
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			request := httptest.NewRequest(http.MethodGet, test.path, nil)
			if test.headerName != "" {
				value := "modelstestkey"
				if test.headerName == "Authorization" {
					value = "Bearer " + value
				}
				request.Header.Set(test.headerName, value)
			}

			engine.ServeHTTP(recorder, request)

			require.Equal(t, http.StatusOK, recorder.Code)
			var payload map[string]any
			require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &payload))
			assert.Contains(t, payload, test.expectedField)
			assert.NotContains(t, payload, "error")
			if test.expectedObject != "" {
				assert.Equal(t, test.expectedObject, payload["object"])
			}
		})
	}
}

func TestGeminiRelayHandsLongRunningPredictionToPluginRoute(t *testing.T) {
	setupRelayRouterTestDB(t)
	require.NoError(t, i18n.Init())
	user := model.User{Username: "veo-user", Status: common.UserStatusEnabled, Group: "default", Quota: 100}
	require.NoError(t, model.DB.Create(&user).Error)
	require.NoError(t, model.DB.Create(&model.Token{UserId: user.Id, Key: "veotestkey", Status: common.TokenStatusEnabled, ExpiredTime: -1, UnlimitedQuota: true}).Error)

	engine := gin.New()
	SetRelayRouter(engine)
	source, err := plugins.Source("google")
	require.NoError(t, err)
	registry := jsplugin.NewRegistry()
	_, err = registry.RegisterFactory(source, jsplugin.Options{Key: "google"})
	require.NoError(t, err)
	// The plugin route authenticates as in production, then names itself.
	handlers := func(generation *jsplugin.RoutingGeneration, group jsplugin.RouteGroup) []gin.HandlerFunc {
		production := productionPluginRouteHandlers(generation, group)
		return []gin.HandlerFunc{production[0], production[1], production[2], func(c *gin.Context) {
			c.String(http.StatusOK, "plugin %s for user %d", group.Bindings[0].Plugin.Meta.Key, c.GetInt("id"))
		}}
	}
	require.NoError(t, registry.SetGenerationPreparer(newPluginGenerationBuilder(engine.Routes(), nil, handlers).prepare))
	require.Empty(t, registry.RoutingErrors())
	previousRegistry := defaultPluginDispatcher.registry
	defaultPluginDispatcher.registry = registry
	t.Cleanup(func() { defaultPluginDispatcher.registry = previousRegistry })
	engine.NoRoute(defaultPluginDispatcher.dispatch)

	for _, testCase := range []struct {
		method   string
		path     string
		toPlugin bool
	}{
		{method: http.MethodPost, path: "/v1beta/models/veo-3.1-generate-preview:predictLongRunning", toPlugin: true},
		{method: http.MethodGet, path: "/v1beta/models/veo-3.1-generate-preview/operations/task_sample", toPlugin: true},
		{method: http.MethodPost, path: "/v1beta/models/gemini-2.5-flash:generateContent"},
	} {
		t.Run(testCase.path, func(t *testing.T) {
			request := httptest.NewRequest(testCase.method, testCase.path, strings.NewReader(`{}`))
			request.Header.Set("x-goog-api-key", "veotestkey")
			recorder := httptest.NewRecorder()
			engine.ServeHTTP(recorder, request)

			if testCase.toPlugin {
				assert.Equal(t, fmt.Sprintf("plugin google for user %d", user.Id), recorder.Body.String())
				return
			}
			// The relay looks for a Gemini channel serving the model; there is none.
			assert.Equal(t, http.StatusNotFound, recorder.Code)
			assert.Contains(t, recorder.Body.String(), `"code":"model_not_found"`)
		})
	}
}

func setupRelayRouterTestDB(t *testing.T) {
	t.Helper()

	gin.SetMode(gin.TestMode)
	originalIsMasterNode := common.IsMasterNode
	originalRedisEnabled := common.RedisEnabled
	originalSQLitePath := common.SQLitePath
	originalMainDatabaseType := common.MainDatabaseType()
	originalLogDatabaseType := common.LogDatabaseType()
	originalSQLDSN, hadSQLDSN := os.LookupEnv("SQL_DSN")

	common.IsMasterNode = false
	common.RedisEnabled = false
	common.SQLitePath = fmt.Sprintf("file:%s?mode=memory&cache=shared", strings.ReplaceAll(t.Name(), "/", "_"))
	common.SetDatabaseTypes(common.DatabaseTypeSQLite, common.DatabaseTypeSQLite)
	require.NoError(t, os.Setenv("SQL_DSN", "local"))
	require.NoError(t, model.InitDB())
	model.LOG_DB = model.DB
	require.NoError(t, model.DB.AutoMigrate(&model.User{}, &model.Token{}, &model.Ability{}))

	t.Cleanup(func() {
		if sqlDB, err := model.DB.DB(); err == nil {
			_ = sqlDB.Close()
		}
		common.IsMasterNode = originalIsMasterNode
		common.RedisEnabled = originalRedisEnabled
		common.SQLitePath = originalSQLitePath
		common.SetDatabaseTypes(originalMainDatabaseType, originalLogDatabaseType)
		if hadSQLDSN {
			require.NoError(t, os.Setenv("SQL_DSN", originalSQLDSN))
		} else {
			require.NoError(t, os.Unsetenv("SQL_DSN"))
		}
	})
}
