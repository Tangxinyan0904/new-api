package controller

import (
	"strconv"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/setting/console_setting"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/gin-gonic/gin"
)

// Keep the activity directory independent of expensive referral and draw
// history queries. Each detail page loads only its own records.
func GetActivityCenter(c *gin.Context) {
	wheel := operation_setting.GetWheelConfig()
	invite := operation_setting.GetAffiliateSetting()
	rewards, err := model.GetActivityRewardAccount(c.GetInt("id"))
	if err != nil {
		common.ApiError(c, err)
		return
	}
	// The settings loader replaces the entire map on each save.
	common.OptionMapRWMutex.RLock()
	notices := console_setting.GetConsoleSetting().ActivityNotices
	common.OptionMapRWMutex.RUnlock()
	common.ApiSuccess(c, gin.H{
		"notices":  notices,
		"rewards":  rewards,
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

func ListSelfActivityRewards(c *gin.Context) {
	page := common.GetPageQuery(c)
	items, total, err := model.ListUserActivityRewards(c.GetInt("id"), page)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	page.SetItems(items)
	page.SetTotal(int(total))
	common.ApiSuccess(c, page)
}

func ListActivityTransfers(c *gin.Context) {
	page := common.GetPageQuery(c)
	items, total, err := model.ListActivityTransfers(c.Query("status"), page)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	page.SetItems(items)
	page.SetTotal(int(total))
	common.ApiSuccess(c, page)
}

func activityTransferAuditParams(r *model.ActivityRewardRecord) map[string]any {
	// Only committed transfers with validated amounts reach the audit log.
	total := r.WheelQuota + r.CashbackQuota
	return map[string]any{
		"request_id": r.ID, "target_user_id": r.UserID, "wheel_quota": r.WheelQuota, "cashback_quota": r.CashbackQuota,
		"quota": total, "amount": logger.LogQuota(total), "reason": r.Reason,
	}
}

func RequestActivityTransfer(c *gin.Context) {
	var input struct {
		Revision int64 `json:"revision"`
	}
	if common.DecodeJsonBody(c.Request.Body, &input) != nil || input.Revision <= 0 {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	request, err := model.RequestActivityTransfer(c.GetInt("id"), input.Revision)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	recordUserSecurityAudit(c, request.UserID, "activity.transfer.request", activityTransferAuditParams(request))
	common.ApiSuccess(c, request)
}

func ApproveActivityTransfer(c *gin.Context) {
	reviewActivityTransfer(c, model.ActivityRewardApproved, "")
}

func RejectActivityTransfer(c *gin.Context) {
	var input struct {
		Void   bool   `json:"void"`
		Reason string `json:"reason"`
	}
	if common.DecodeJsonBody(c.Request.Body, &input) != nil {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	decision := model.ActivityRewardReturned
	if input.Void {
		decision = model.ActivityRewardVoided
	}
	reviewActivityTransfer(c, decision, input.Reason)
}

func reviewActivityTransfer(c *gin.Context, decision, reason string) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id <= 0 {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	request, err := model.ReviewActivityTransfer(id, c.GetInt("id"), decision, reason)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	action := "activity.transfer." + request.Status
	params := activityTransferAuditParams(request)
	recordManageAuditFor(c, request.UserID, action, params)
	if request.UserID != c.GetInt("id") {
		// Keep the reviewer's request metadata (IP, session and client) on
		// the staff audit event. The recipient only needs the outcome.
		model.RecordOperationAuditLog(request.UserID, c.GetInt("role"), auditContentEN(action, params), "", action, params, auditOperatorInfo(c), nil)
	}
	common.ApiSuccess(c, request)
}
