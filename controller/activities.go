package controller

import (
	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/gin-gonic/gin"
)

// Keep the activity directory independent of expensive referral and draw
// history queries. Each detail page loads only its own records.
func GetActivityCenter(c *gin.Context) {
	wheel := operation_setting.GetWheelConfig()
	invite := operation_setting.GetAffiliateSetting()
	common.ApiSuccess(c, gin.H{
		"now":      common.GetTimestamp(),
		"wheel":    gin.H{"enabled": wheel.Enabled, "starts_at": wheel.StartsAt, "ends_at": wheel.EndsAt, "threshold_usd": operation_setting.WheelThresholdUSD},
		"cashback": operation_setting.GetUsageCashbackConfig(),
		"invite":   gin.H{"enabled": invite.RebateEnabled, "starts_at": invite.StartsAt, "ends_at": invite.EndsAt, "rate_percent": invite.RebateRatePercent, "invitee_cap_quota": invite.InviteeCapQuota, "period": max(1, invite.Period)},
	})
}

func GetUsageCashback(c *gin.Context) {
	history, err := model.ListUsageCashback(c.GetInt("id"))
	if err != nil {
		common.ApiError(c, err)
		return
	}
	now := common.GetTimestamp()
	common.ApiSuccess(c, gin.H{
		"today_start": model.ActivityDayStart(now),
		"history":     history,
		"config":      operation_setting.GetUsageCashbackConfig(),
	})
}

func ClaimUsageCashback(c *gin.Context) {
	var req struct {
		DayStart int64 `json:"day_start"`
	}
	if err := common.DecodeJson(c.Request.Body, &req); err != nil || req.DayStart <= 0 {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	userID := c.GetInt("id")
	receipt, err := model.ClaimUsageCashback(userID, req.DayStart)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	recordUserSecurityAudit(c, userID, "activity.cashback.claim", map[string]any{
		"day_start": receipt.DayStart, "usage_quota": receipt.UsageQuota,
		"quota": receipt.RewardQuota, "amount": logger.LogQuota(receipt.RewardQuota),
	})
	common.ApiSuccess(c, receipt)
}
