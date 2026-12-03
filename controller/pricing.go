package controller

import (
	"net/http"
	"slices"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/relay/helper"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting/billing_setting"
	"github.com/QuantumNous/new-api/setting/ratio_setting"

	"github.com/gin-gonic/gin"
)

func filterPricingByUsableGroups(pricing []model.Pricing, usableGroup map[string]string) []model.Pricing {
	if len(pricing) == 0 {
		return pricing
	}
	if len(usableGroup) == 0 {
		return []model.Pricing{}
	}

	filtered := make([]model.Pricing, 0, len(pricing))
	for _, item := range pricing {
		// The pricing cache is shared by all viewers.
		groups := make([]string, 0, len(item.EnableGroup))
		for _, group := range item.EnableGroup {
			if _, ok := usableGroup[group]; ok || group == "all" {
				groups = append(groups, group)
			}
		}
		if len(groups) > 0 {
			item.EnableGroup = groups
			filtered = append(filtered, item)
		}
	}
	return filtered
}

func GetPricing(c *gin.Context) {
	userGroup := common.GetContextKeyString(c, constant.ContextKeyUserGroup)
	usableGroup := service.GetUserUsableGroups(userGroup)
	pricing := filterPricingByUsableGroups(model.GetPricing(), usableGroup)
	groupRatio, originalGroupRatio := ratio_setting.GetVisibleGroupRatios(userGroup, usableGroup)

	c.JSON(200, gin.H{
		"success":              true,
		"data":                 pricing,
		"vendors":              model.GetVendors(),
		"group_ratio":          groupRatio,
		"original_group_ratio": originalGroupRatio,
		"usable_group":         usableGroup,
		"supported_endpoint":   model.GetSupportedEndpointMap(),
		"auto_groups":          service.GetUserAutoGroup(userGroup),
		"pricing_version":      "a42d372ccf0b5dd13ecf71203521f9d2",
	})
}

func GetImageStudioPrice(c *gin.Context) {
	group, name := c.Query("group"), c.Query("model")
	userGroup := common.GetContextKeyString(c, constant.ContextKeyUserGroup)
	if name == "" || !strings.Contains(group, "生图") || !service.IsUserSelectableGroup(userGroup, group) ||
		!slices.Contains(model.GetGroupEnabledModels(group), name) {
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Model not found"))
		return
	}

	for _, price := range model.GetPricing() {
		if price.ModelName != name {
			continue
		}
		if price.BillingExpr == "" && len(price.BillingPluginVariants) == 0 {
			settings, _ := common.GetContextKeyType[dto.UserSetting](c, constant.ContextKeyUserSetting)
			if billing_setting.GetBillingMode(name) == billing_setting.BillingModeTieredExpr ||
				(!settings.AcceptUnsetRatioModel && !helper.HasModelBillingConfig(name)) {
				break
			}
		}
		ratios, _ := ratio_setting.GetVisibleGroupRatios(userGroup, map[string]string{group: ""})
		ratio, ok := ratios[group]
		if !ok {
			break
		}
		// The catalog is shared by every viewer. Limit this copy to the requested group.
		price.EnableGroup = []string{group}
		common.ApiSuccess(c, gin.H{"model": price, "group_ratio": ratio})
		return
	}
	common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Model not found"))
}

func ResetModelRatio(c *gin.Context) {
	defaultStr := ratio_setting.DefaultModelRatio2JSONString()
	err := model.UpdateOption("ModelRatio", defaultStr)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	err = ratio_setting.UpdateModelRatioByJSONString(defaultStr)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccessT(c, "Model ratios reset", nil)
}
