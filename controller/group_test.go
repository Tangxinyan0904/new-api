package controller

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/setting"
	"github.com/QuantumNous/new-api/setting/ratio_setting"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestImageStudioPriceForSelectedGroup(t *testing.T) {
	const group = "公开生图"
	const hidden = "内部生图"
	const priced = "studio-price-available"
	const unpriced = "studio-price-unconfigured"
	db := setupModelListControllerTestDB(t)
	withSelfUseModeDisabled(t)
	model.InvalidatePricingCache()
	t.Cleanup(model.InvalidatePricingCache)
	base, special, usable := ratio_setting.GroupRatio2JSONString(), ratio_setting.GroupGroupRatio2JSONString(), setting.UserUsableGroups2JSONString()
	oldPrices := ratio_setting.ModelPrice2JSONString()
	t.Cleanup(func() {
		require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(base))
		require.NoError(t, ratio_setting.UpdateGroupGroupRatioByJSONString(special))
		require.NoError(t, setting.UpdateUserUsableGroupsByJSONString(usable))
		require.NoError(t, ratio_setting.UpdateModelPriceByJSONString(oldPrices))
	})
	require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(`{"公开生图":2,"内部生图":3,"chat":1}`))
	require.NoError(t, ratio_setting.UpdateGroupGroupRatioByJSONString(`{"vip":{"公开生图":0}}`))
	require.NoError(t, setting.UpdateUserUsableGroupsByJSONString(`{"公开生图":"Images","chat":"Chat"}`))
	require.NoError(t, ratio_setting.UpdateModelPriceByJSONString(`{"studio-price-available":0.08,"studio-price-private":0.7}`))
	require.NoError(t, db.Create(&[]model.Ability{
		{Model: priced, Group: group, ChannelId: 1, Enabled: true},
		{Model: priced, Group: hidden, ChannelId: 2, Enabled: true},
		{Model: priced, Group: "chat", ChannelId: 3, Enabled: true},
		{Model: "studio-price-private", Group: hidden, ChannelId: 2, Enabled: true},
		{Model: unpriced, Group: group, ChannelId: 1, Enabled: true},
		{Model: "nano-banana-3", Group: group, ChannelId: 1, Enabled: true},
		{Model: "seedream-5.5", Group: group, ChannelId: 1, Enabled: true},
	}).Error)
	get := func(userGroup, selectedGroup, name string, allowUnset bool) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(rec)
		query := url.Values{"group": {selectedGroup}, "model": {name}}
		c.Request = httptest.NewRequest(http.MethodGet, "/api/user/image-studio/price?"+query.Encode(), nil)
		common.SetContextKey(c, constant.ContextKeyUserGroup, userGroup)
		common.SetContextKey(c, constant.ContextKeyUserSetting, dto.UserSetting{AcceptUnsetRatioModel: allowUnset})
		GetImageStudioPrice(c)
		return rec
	}
	for viewer, expectedRatio := range map[string]float64{"default": 2, "vip": 0} {
		rec := get(viewer, group, priced, false)
		require.Equal(t, http.StatusOK, rec.Code)
		var response struct {
			Data struct {
				Model      model.Pricing `json:"model"`
				GroupRatio *float64      `json:"group_ratio"`
			} `json:"data"`
		}
		require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &response))
		require.NotNil(t, response.Data.GroupRatio)
		assert.Equal(t, expectedRatio, *response.Data.GroupRatio)
		assert.Equal(t, priced, response.Data.Model.ModelName)
		assert.Equal(t, 0.08, response.Data.Model.ModelPrice)
		assert.Equal(t, []string{group}, response.Data.Model.EnableGroup)
		assert.NotContains(t, rec.Body.String(), hidden, "pricing scopes must follow the selected image group")
	}
	for _, inputs := range [][2]string{{group, "unknown"}, {group, "studio-price-private"}, {hidden, priced}, {"chat", priced}, {group, unpriced}} {
		rec := get("vip", inputs[0], inputs[1], false)
		require.Equal(t, http.StatusNotFound, rec.Code)
		assert.NotContains(t, rec.Body.String(), "model_price")
	}
	assert.Equal(t, http.StatusOK, get("vip", group, unpriced, true).Code)
	for _, name := range []string{"nano-banana-3", "seedream-5.5"} {
		rec := get("default", group, name, false)
		require.Equal(t, http.StatusOK, rec.Code)
		var quote struct {
			Data struct {
				Model model.Pricing `json:"model"`
			} `json:"data"`
		}
		require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &quote))
		assert.Equal(t, "tiered_expr", quote.Data.Model.BillingMode)
		assert.Contains(t, quote.Data.Model.BillingExpr, `param("size")`)
	}
	require.NoError(t, ratio_setting.UpdateModelPriceByJSONString(`{"nano-banana-3":0.125}`))
	model.InvalidatePricingCache()
	overridden := get("default", group, "nano-banana-3", false)
	require.Equal(t, http.StatusOK, overridden.Code)
	assert.Contains(t, overridden.Body.String(), `"model_price":0.125`)
}

func TestGetGroupRatiosListsBaseAndSpecialRatios(t *testing.T) {
	originalRatios := ratio_setting.GroupRatio2JSONString()
	originalSpecialRatios := ratio_setting.GroupGroupRatio2JSONString()
	require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(`{"default":1,"cheap":0.5}`))
	require.NoError(t, ratio_setting.UpdateGroupGroupRatioByJSONString(`{"vip":{"cheap":0.4}}`))
	t.Cleanup(func() {
		require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(originalRatios))
		require.NoError(t, ratio_setting.UpdateGroupGroupRatioByJSONString(originalSpecialRatios))
	})

	gin.SetMode(gin.TestMode)
	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Request = httptest.NewRequest(http.MethodGet, "/api/group/ratios", nil)
	GetGroupRatios(c)

	var response struct {
		Success bool `json:"success"`
		Data    struct {
			GroupRatio      map[string]float64            `json:"group_ratio"`
			GroupGroupRatio map[string]map[string]float64 `json:"group_group_ratio"`
		} `json:"data"`
	}
	require.Equal(t, http.StatusOK, recorder.Code)
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
	assert.True(t, response.Success)
	assert.Equal(t, map[string]float64{"default": 1, "cheap": 0.5}, response.Data.GroupRatio)
	assert.Equal(t, map[string]map[string]float64{"vip": {"cheap": 0.4}}, response.Data.GroupGroupRatio)
}

func TestPriceNoticeTracksOnlyCurrentViewerPrices(t *testing.T) {
	db := setupModelListControllerTestDB(t)
	withSelfUseModeDisabled(t)
	base, special, usable := ratio_setting.GroupRatio2JSONString(), ratio_setting.GroupGroupRatio2JSONString(), setting.UserUsableGroups2JSONString()
	prices := ratio_setting.ModelPrice2JSONString()
	t.Cleanup(func() {
		require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(base))
		require.NoError(t, ratio_setting.UpdateGroupGroupRatioByJSONString(special))
		require.NoError(t, setting.UpdateUserUsableGroupsByJSONString(usable))
		require.NoError(t, ratio_setting.UpdateModelPriceByJSONString(prices))
		model.InvalidatePricingCache()
	})
	require.NoError(t, setting.UpdateUserUsableGroupsByJSONString(`{"gpt":"Visible","auto":"Automatic","free":""}`))
	require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(`{"gpt":1,"auto":1,"free":0,"staff":2}`))
	require.NoError(t, ratio_setting.UpdateGroupGroupRatioByJSONString(`{"vip":{"gpt":0.5}}`))
	require.NoError(t, ratio_setting.UpdateModelPriceByJSONString(`{"image":0.04}`))
	require.NoError(t, db.Create(&[]model.Ability{
		{Model: "image", Group: "gpt", ChannelId: 1, Enabled: true},
		{Model: "image", Group: "staff", ChannelId: 2, Enabled: true},
		{Model: "hidden", Group: "staff", ChannelId: 2, Enabled: true},
	}).Error)
	model.InvalidatePricingCache()
	request := func(id int, etag string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "/api/pricing?view=changes&user_group=staff", nil)
		req.Header.Set("If-None-Match", etag)
		engine := gin.New()
		engine.GET("/api/pricing", func(c *gin.Context) {
			if id > 0 {
				c.Set("id", id)
				common.SetContextKey(c, constant.ContextKeyUserGroup, "vip")
			}
			GetPricing(c)
		})
		engine.ServeHTTP(rec, req)
		return rec
	}
	assert.Equal(t, http.StatusUnauthorized, request(0, "").Code)
	first := request(17, "")
	require.Equal(t, http.StatusOK, first.Code)
	var view struct {
		Success bool
		Viewer  int                `json:"viewer_id"`
		Ratios  map[string]float64 `json:"group_ratio"`
		Data    []model.Pricing
	}
	require.NoError(t, common.Unmarshal(first.Body.Bytes(), &view))
	require.True(t, view.Success)
	assert.Equal(t, 17, view.Viewer)
	assert.Equal(t, map[string]float64{"gpt": 0.5, "free": 0}, view.Ratios)
	require.Len(t, view.Data, 1)
	assert.Equal(t, "image", view.Data[0].ModelName)
	assert.Equal(t, []string{"gpt"}, view.Data[0].EnableGroup)
	assert.Equal(t, 0.04, view.Data[0].ModelPrice)
	for _, field := range []string{"model_order", "vendors", "original_group_ratio", "staff"} {
		assert.NotContains(t, first.Body.String(), field)
	}
	tag := first.Header().Get("ETag")
	require.NotEmpty(t, tag)
	cached := request(17, tag)
	assert.Equal(t, http.StatusNotModified, cached.Code)
	assert.Empty(t, cached.Body.Bytes())
	assert.Equal(t, http.StatusOK, request(18, tag).Code)
	require.NoError(t, ratio_setting.UpdateGroupGroupRatioByJSONString(`{"vip":{"gpt":0.4}}`))
	changed := request(17, tag)
	assert.Equal(t, http.StatusOK, changed.Code)
	require.NoError(t, ratio_setting.UpdateModelPriceByJSONString(`{"image":0.09}`))
	model.InvalidatePricingCache()
	assert.Equal(t, http.StatusOK, request(17, changed.Header().Get("ETag")).Code)
}

func TestPriceNoticeIgnoresProviderGroupOrderAndHiddenProviders(t *testing.T) {
	view := func(groups []string, tag string) *httptest.ResponseRecorder {
		prices := []model.Pricing{{
			ModelName: "test", EnableGroup: groups, OrdinaryPricing: true, OrdinaryPricingGroups: groups,
			BillingPluginVariants: []model.PricingPluginVariant{
				{PluginKey: "film", EnableGroups: groups},
				{PluginKey: "private-provider", EnableGroups: []string{"staff"}},
			},
		}}
		rec := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(rec)
		c.Set("id", 17)
		c.Request = httptest.NewRequest(http.MethodGet, "/api/pricing?view=changes", nil)
		c.Request.Header.Set("If-None-Match", tag)
		visible := filterPricingByUsableGroups(prices, map[string]string{"a": "", "b": ""})
		servePriceNotice(c, visible, map[string]float64{"a": 1, "b": 2})
		c.Writer.WriteHeaderNow()
		return rec
	}
	unordered := []string{"b", "a"}
	first := view(unordered, "")
	require.Equal(t, http.StatusOK, first.Code)
	assert.NotContains(t, first.Body.String(), "private-provider")
	assert.Equal(t, []string{"b", "a"}, unordered, "the catalog is shared with other viewers")
	tag := first.Header().Get("ETag")
	require.NotEmpty(t, tag)
	assert.Equal(t, http.StatusNotModified, view([]string{"a", "b"}, tag).Code)
}

func TestGroupAndPricingAPIsShowOnlyTheViewersApplicableOriginalRatios(t *testing.T) {
	base, special, usable := ratio_setting.GroupRatio2JSONString(), ratio_setting.GroupGroupRatio2JSONString(), setting.UserUsableGroups2JSONString()
	t.Cleanup(func() {
		require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(base))
		require.NoError(t, ratio_setting.UpdateGroupGroupRatioByJSONString(special))
		require.NoError(t, setting.UpdateUserUsableGroupsByJSONString(usable))
	})
	require.NoError(t, setting.UpdateUserUsableGroupsByJSONString(`{"default":"Default","free":"Free","premium":"Premium","same":"Same","auto":"Auto"}`))
	require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(`{"default":1,"free":3,"premium":0,"same":1,"hidden":2}`))
	require.NoError(t, ratio_setting.UpdateGroupGroupRatioByJSONString(`{"member":{"default":0.5,"free":0,"premium":2,"same":1,"hidden":0.1,"auto":0.5},"other":{"same":0.2},"":{"default":0.25}}`))
	db := setupModelListControllerTestDB(t)
	require.NoError(t, db.AutoMigrate(&model.Option{}, &model.SystemTask{}))
	originalOptions := common.OptionMap
	common.OptionMap = map[string]string{}
	t.Cleanup(func() { common.OptionMap = originalOptions })
	prev, err := common.Marshal(ratio_setting.GetGroupRatioSetting().RecommendedGroups)
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, model.UpdateOption(ratio_setting.RecommendedGroupsOption, string(prev))) })
	require.NoError(t, model.UpdateOption(ratio_setting.RecommendedGroupsOption, `["premium","hidden","auto"]`))
	require.Error(t, model.UpdateOption(ratio_setting.RecommendedGroupsOption, `[true]`))
	var saved model.Option
	require.NoError(t, db.Where(&model.Option{Key: ratio_setting.RecommendedGroupsOption}).First(&saved).Error)
	assert.JSONEq(t, `["premium","hidden","auto"]`, saved.Value)
	member := model.User{Username: "ratio-member", Group: "member"}
	require.NoError(t, db.Create(&member).Error)
	model.InvalidatePricingCache()
	t.Cleanup(model.InvalidatePricingCache)

	for _, tc := range []struct {
		name, group       string
		id                int
		ratios, originals map[string]float64
	}{
		{"member", member.Group, member.Id, map[string]float64{"default": 0.5, "free": 0, "premium": 2, "same": 1}, map[string]float64{"default": 1, "free": 3, "premium": 0}},
		{"guest", "", 0, map[string]float64{"default": 1, "free": 3, "premium": 0, "same": 1}, map[string]float64{}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			pricing := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(pricing)
			c.Request = httptest.NewRequest(http.MethodGet, "/api/pricing", nil)
			common.SetContextKey(c, constant.ContextKeyUserGroup, tc.group)
			GetPricing(c)
			var prices struct {
				GroupRatio         map[string]float64 `json:"group_ratio"`
				OriginalGroupRatio map[string]float64 `json:"original_group_ratio"`
			}
			require.Equal(t, http.StatusOK, pricing.Code)
			require.NoError(t, common.Unmarshal(pricing.Body.Bytes(), &prices))
			assert.Equal(t, tc.ratios, prices.GroupRatio)
			assert.Equal(t, tc.originals, prices.OriginalGroupRatio)

			groups := httptest.NewRecorder()
			c, _ = gin.CreateTestContext(groups)
			c.Request = httptest.NewRequest(http.MethodGet, "/api/user/self/groups", nil)
			c.Set("id", tc.id)
			common.SetContextKey(c, constant.ContextKeyUserGroup, tc.group)
			GetUserGroups(c)
			var result struct {
				Data map[string]map[string]any `json:"data"`
			}
			require.Equal(t, http.StatusOK, groups.Code)
			require.NoError(t, common.Unmarshal(groups.Body.Bytes(), &result))
			require.Len(t, result.Data, len(tc.ratios)+1)
			assert.Equal(t, "auto", result.Data["auto"]["ratio"])
			assert.Equal(t, true, result.Data["auto"]["recommended"])
			assert.NotContains(t, result.Data, "hidden")
			assert.NotContains(t, result.Data["auto"], "original_ratio")
			for group, effective := range tc.ratios {
				require.Contains(t, result.Data, group)
				assert.Equal(t, effective, result.Data[group]["ratio"])
				assert.Equal(t, group == "premium", result.Data[group]["recommended"])
				if original, ok := tc.originals[group]; ok {
					assert.Equal(t, original, result.Data[group]["original_ratio"])
				} else {
					assert.NotContains(t, result.Data[group], "original_ratio")
				}
			}
		})
	}
}
