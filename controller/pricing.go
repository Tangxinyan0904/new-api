package controller

import (
	"net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/pkg/jsplugin"
	"github.com/QuantumNous/new-api/relay/helper"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting/billing_setting"
	"github.com/QuantumNous/new-api/setting/operation_setting"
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
		// The pricing cache is shared by all viewers. Rebuild group lists
		// without changing the cached variants or revealing other groups.
		item.EnableGroup = usablePricingGroups(item.EnableGroup, usableGroup)
		if len(item.EnableGroup) == 0 {
			continue
		}
		if !item.OrdinaryPricing {
			item.OrdinaryPricingGroups = nil
		} else if item.OrdinaryPricingGroups != nil {
			item.OrdinaryPricingGroups = usablePricingGroups(item.OrdinaryPricingGroups, usableGroup)
			item.OrdinaryPricing = len(item.OrdinaryPricingGroups) > 0
		}
		variants := item.BillingPluginVariants
		if len(variants) == 0 {
			filtered = append(filtered, item)
			continue
		}
		item.BillingPluginVariants = nil
		for _, variant := range variants {
			if variant.EnableGroups != nil {
				variant.EnableGroups = usablePricingGroups(variant.EnableGroups, usableGroup)
				if len(variant.EnableGroups) == 0 {
					// Preserve field units for historical logs without offering
					// this provider's price or disclosing its channel groups.
					if item.BillingPluginUsageSchemas == nil {
						item.BillingPluginUsageSchemas = make(map[string]map[string]jsplugin.UsageFieldSchema)
					}
					item.BillingPluginUsageSchemas[variant.PluginKey] = variant.BillingUsageSchema
					continue
				}
			}
			item.BillingPluginVariants = append(item.BillingPluginVariants, variant)
		}
		// Clearing a task expression must not expose a saved per-request
		// price when no remaining channel offers an ordinary quote.
		if len(item.BillingPluginVariants) == 0 && !item.OrdinaryPricing {
			item.BillingMode = ""
			item.BillingExpr = ""
			item.QuotaType = 0
			item.ModelPrice = 0
			item.PriceUnavailable = true
		}
		filtered = append(filtered, item)
	}
	return filtered
}

func usablePricingGroups(groups []string, usable map[string]string) []string {
	visible := make([]string, 0, len(groups))
	for _, group := range groups {
		if _, ok := usable[group]; ok || group == "all" {
			visible = append(visible, group)
		}
	}
	return visible
}

func GetPricing(c *gin.Context) {
	notice := c.Query("view") == "changes"
	if notice && c.GetInt("id") <= 0 {
		c.AbortWithStatus(http.StatusUnauthorized)
		return
	}
	userGroup := common.GetContextKeyString(c, constant.ContextKeyUserGroup)
	usableGroup := service.GetUserUsableGroups(userGroup)
	groupRatio, originalGroupRatio := ratio_setting.GetVisibleGroupRatios(userGroup, usableGroup)
	if notice {
		// Auto delegates to real groups. Only groups with a selectable price
		// can be compared across visits, including a zero personal multiplier.
		delete(groupRatio, "auto")
		delete(groupRatio, "")
		for group := range usableGroup {
			if _, ok := groupRatio[group]; !ok {
				delete(usableGroup, group)
			}
		}
	}
	pricing := filterPricingByUsableGroups(model.GetPricing(), usableGroup)
	if notice {
		servePriceNotice(c, pricing, groupRatio)
		return
	}

	c.JSON(200, gin.H{
		"success":              true,
		"data":                 pricing,
		"vendors":              model.GetVendors(),
		"group_ratio":          groupRatio,
		"original_group_ratio": originalGroupRatio,
		"usable_group":         usableGroup,
		"supported_endpoint":   model.GetSupportedEndpointMap(),
		"auto_groups":          service.GetUserAutoGroup(userGroup),
		"model_order":          service.BuildModelSquareOrder(pricing),
		"pricing_version":      "a42d372ccf0b5dd13ecf71203521f9d2",
	})
}

// The returning visitor needs rates, not catalog metadata or usage rankings.
// Only edit the viewer-specific copies made by filterPricingByUsableGroups.
func servePriceNotice(c *gin.Context, pricing []model.Pricing, ratios map[string]float64) {
	for i := range pricing {
		p := &pricing[i]
		p.Description, p.Icon, p.Tags, p.OwnerBy, p.PricingVersion = "", "", "", "", ""
		p.VendorID = 0
		p.SupportedEndpointTypes = nil
		p.BillingUsageExamples = nil
		// Historical schemas can contain providers unavailable to this viewer.
		p.BillingPluginUsageSchemas = nil
		for j := range p.BillingPluginVariants {
			variant := &p.BillingPluginVariants[j]
			variant.Icon = ""
			variant.BillingUsageExamples = nil
			slices.Sort(variant.EnableGroups)
		}
		slices.SortFunc(p.BillingPluginVariants, func(a, b model.PricingPluginVariant) int {
			return strings.Compare(a.PluginKey, b.PluginKey)
		})
		slices.Sort(p.EnableGroup)
		slices.Sort(p.OrdinaryPricingGroups)
	}
	slices.SortFunc(pricing, func(a, b model.Pricing) int { return strings.Compare(a.ModelName, b.ModelName) })
	body, err := common.Marshal(gin.H{
		"success":     true,
		"viewer_id":   c.GetInt("id"),
		"group_ratio": ratios,
		"data":        pricing,
	})
	if err != nil {
		common.ApiError(c, err)
		return
	}
	etag := common.ETagFor("price-notice:v1", string(body))
	c.Header("ETag", etag)
	if common.ETagMatches(c.GetHeader("If-None-Match"), etag) {
		c.Status(http.StatusNotModified)
		return
	}
	c.Data(http.StatusOK, "application/json; charset=utf-8", body)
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
		selected := map[string]string{group: ""}
		visible := filterPricingByUsableGroups([]model.Pricing{price}, selected)
		if len(visible) == 0 || visible[0].PriceUnavailable {
			break
		}
		price = visible[0]
		price.BillingPluginUsageSchemas = nil
		if price.BillingExpr == "" && len(price.BillingPluginVariants) == 0 {
			settings, _ := common.GetContextKeyType[dto.UserSetting](c, constant.ContextKeyUserSetting)
			if billing_setting.GetBillingMode(name) == billing_setting.BillingModeTieredExpr ||
				(!settings.AcceptUnsetRatioModel && !helper.HasModelBillingConfig(name)) {
				break
			}
		}
		ratios, _ := ratio_setting.GetVisibleGroupRatios(userGroup, selected)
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

type modelSquareUsage struct {
	ModelName  string `json:"model_name"`
	Icon       string `json:"icon,omitempty"`
	VendorName string `json:"vendor_name,omitempty"`
	VendorIcon string `json:"vendor_icon,omitempty"`
	Requests   int64  `json:"requests"`
	Tokens     int64  `json:"tokens"`
}

// GetModelSquareUsage lists every model of the model square, whichever group
// can see it, with its usage for the order preview.
func GetModelSquareUsage(c *gin.Context) {
	days := c.DefaultQuery("days", "7")
	if err := operation_setting.ValidateModelSquareOption("model_square_setting.sort_days", days); err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, err)
		return
	}
	dayCount, _ := strconv.Atoi(days)
	totals, err := service.GetModelUsageTotals(dayCount)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	usage := make(map[string]model.ModelUsageTotal, len(totals))
	for _, total := range totals {
		usage[total.ModelName] = total
	}
	pricing := model.GetPricing()
	vendors := make(map[int]model.PricingVendor)
	for _, vendor := range model.GetVendors() {
		vendors[vendor.ID] = vendor
	}
	rows := make([]modelSquareUsage, 0, len(pricing))
	for _, item := range pricing {
		vendor := vendors[item.VendorID]
		total := usage[item.ModelName]
		rows = append(rows, modelSquareUsage{
			ModelName:  item.ModelName,
			Icon:       item.Icon,
			VendorName: vendor.Name,
			VendorIcon: vendor.Icon,
			Requests:   total.Requests,
			Tokens:     total.Tokens,
		})
	}
	common.ApiSuccess(c, rows)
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
