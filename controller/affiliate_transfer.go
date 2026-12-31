package controller

import (
	"strconv"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/gin-gonic/gin"
)

func GetWeeklyReport(c *gin.Context) {
	report, err := model.GetWeeklyReport(c.Request.Context(), c.GetInt("id"), c.GetString("group"), time.Now())
	if err != nil {
		common.ApiErrorT(c, "Database error, please contact the administrator")
		return
	}
	common.ApiSuccess(c, report)
}

func GetAffiliateRebateSummary(c *gin.Context) {
	summary, err := model.GetAffiliateRebateSummary(c.GetInt("id"))
	if err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccess(c, struct {
		*model.AffiliateRebateSummary
		PaymentComplianceConfirmed bool `json:"payment_compliance_confirmed"`
	}{summary, operation_setting.IsPaymentComplianceConfirmed()})
}

func CreateAffiliateTransferRequest(c *gin.Context) {
	if !requirePaymentCompliance(c) {
		return
	}

	request, err := model.CreateAffiliateTransferRequest(c.GetInt("id"))
	if err != nil {
		common.ApiError(c, err)
		return
	}
	if request.Status == model.AffiliateTransferStatusApproved {
		userLogParams := map[string]any{
			"request_id": request.Id,
			"quota":      request.TotalQuota,
			"amount":     logger.LogQuota(request.TotalQuota),
		}
		recordUserSecurityAudit(c, request.UserId, "affiliate.transfer.auto_approved", userLogParams)
	}
	common.ApiSuccess(c, request)
}

type affiliateOptionsUpdateRequest struct {
	StartsAt          *int64   `json:"starts_at"`
	EndsAt            *int64   `json:"ends_at"`
	InviteeCapQuota   *int     `json:"invitee_cap_quota"`
	Period            *int     `json:"period"`
	StartNewPeriod    bool     `json:"start_new_period"`
	RebateEnabled     *bool    `json:"rebate_enabled"`
	RebateRatePercent *float64 `json:"rebate_rate_percent"`
	MinTransferQuota  *int     `json:"min_transfer_quota"`
	DailyRequestLimit *int     `json:"daily_request_limit"`
	RequireApproval   *bool    `json:"require_approval"`
	ForfeitOnReject   *bool    `json:"forfeit_on_reject"`
	QuotaForInviter   *int     `json:"quota_for_inviter"`
	QuotaForInvitee   *int     `json:"quota_for_invitee"`
}

// UpdateAffiliateOptions saves the whole invitation rebate settings form.
// Rebate-rate history is written with the options, so these keys are not
// accepted by the generic option endpoint.
func UpdateAffiliateOptions(c *gin.Context) {
	var request affiliateOptionsUpdateRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil {
		common.ApiErrorMsg(c, "invalid invitation rebate settings")
		return
	}
	if request.RebateEnabled == nil || request.RebateRatePercent == nil || request.MinTransferQuota == nil ||
		request.DailyRequestLimit == nil || request.RequireApproval == nil || request.ForfeitOnReject == nil ||
		request.QuotaForInviter == nil || request.QuotaForInvitee == nil {
		common.ApiErrorMsg(c, "incomplete invitation rebate settings")
		return
	}
	if (*request.QuotaForInviter > 0 || *request.QuotaForInvitee > 0) && !operation_setting.IsPaymentComplianceConfirmed() {
		common.ApiErrorT(c, "Payment, redemption, subscription, and invitation reward features are disabled. The administrator must confirm compliance terms before enabling them.")
		return
	}
	current := operation_setting.GetAffiliateSetting()
	if request.Period != nil && *request.Period != current.Period || request.StartNewPeriod && request.Period == nil {
		common.ApiErrorT(c, "The invitation period has changed. Refresh the page and try again.")
		return
	}
	if request.StartsAt != nil {
		current.StartsAt = *request.StartsAt
	}
	if request.EndsAt != nil {
		current.EndsAt = *request.EndsAt
	}
	if request.InviteeCapQuota != nil {
		current.InviteeCapQuota = *request.InviteeCapQuota
	}
	update := model.AffiliateOptionsUpdate{
		StartNewPeriod: request.StartNewPeriod,
		Setting: operation_setting.AffiliateSetting{
			StartsAt: current.StartsAt, EndsAt: current.EndsAt, InviteeCapQuota: current.InviteeCapQuota, Period: current.Period,
			RebateEnabled:     *request.RebateEnabled,
			RebateRatePercent: *request.RebateRatePercent,
			MinTransferQuota:  *request.MinTransferQuota,
			DailyRequestLimit: *request.DailyRequestLimit,
			RequireApproval:   *request.RequireApproval,
			ForfeitOnReject:   *request.ForfeitOnReject,
		},
		QuotaForInviter: *request.QuotaForInviter,
		QuotaForInvitee: *request.QuotaForInvitee,
	}
	if err := model.UpdateAffiliateOptions(update, c.GetInt("id")); err != nil {
		common.ApiError(c, err)
		return
	}
	action, period := "affiliate.settings.update", max(1, current.Period)
	if request.StartNewPeriod {
		action = "affiliate.period.start"
		period++
	}
	recordManageAudit(c, action, map[string]any{
		"period":    period,
		"starts_at": current.StartsAt, "ends_at": current.EndsAt, "invitee_cap_quota": current.InviteeCapQuota,
		"start_new_period":    request.StartNewPeriod,
		"rebate_enabled":      update.Setting.RebateEnabled,
		"rebate_rate_percent": update.Setting.RebateRatePercent,
		"min_transfer_quota":  update.Setting.MinTransferQuota,
		"daily_request_limit": update.Setting.DailyRequestLimit,
		"require_approval":    update.Setting.RequireApproval,
		"forfeit_on_reject":   update.Setting.ForfeitOnReject,
		"quota_for_inviter":   update.QuotaForInviter,
		"quota_for_invitee":   update.QuotaForInvitee,
	})
	common.ApiSuccess(c, nil)
}

func ListAffiliateTransferRequests(c *gin.Context) {
	pageInfo := common.GetPageQuery(c)
	items, total, err := model.ListAffiliateTransferRequests(c.Query("status"), pageInfo)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	pageInfo.SetTotal(int(total))
	pageInfo.SetItems(items)
	common.ApiSuccess(c, pageInfo)
}

func ListSelfAffiliateTransferRequests(c *gin.Context) {
	pageInfo := common.GetPageQuery(c)
	items, total, err := model.ListUserAffiliateTransferRequests(c.GetInt("id"), pageInfo)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	pageInfo.SetTotal(int(total))
	pageInfo.SetItems(items)
	common.ApiSuccess(c, pageInfo)
}

func GetAffiliateTransferRequestDetail(c *gin.Context) {
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil {
		common.ApiError(c, err)
		return
	}
	detail, err := model.GetAffiliateTransferRequestDetail(id)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccess(c, detail)
}

func ApproveAffiliateTransferRequest(c *gin.Context) {
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil {
		common.ApiError(c, err)
		return
	}
	detail, err := model.ReviewAffiliateTransferRequest(id, c.GetInt("id"), model.AffiliateTransferStatusApproved, "")
	if err != nil {
		common.ApiError(c, err)
		return
	}
	recordAffiliateTransferApproval(c, detail)
	common.ApiSuccess(c, nil)
}

type approveAllAffiliateTransferRequestsResult struct {
	ApprovedCount int `json:"approved_count"`
}

func ApproveAllAffiliateTransferRequests(c *gin.Context) {
	details, err := model.ApproveAllPendingAffiliateTransferRequests(c.GetInt("id"))
	if err != nil {
		common.ApiError(c, err)
		return
	}
	for _, detail := range details {
		recordAffiliateTransferApproval(c, detail)
	}
	common.ApiSuccess(c, approveAllAffiliateTransferRequestsResult{ApprovedCount: len(details)})
}

func recordAffiliateTransferApproval(c *gin.Context, detail *model.AffiliateTransferRequestDetail) {
	recordManageAudit(c, "affiliate.transfer.approve", affiliateTransferAuditParams(detail, ""))
	userLogParams := map[string]any{
		"request_id": detail.Id,
		"quota":      detail.TotalQuota,
		"amount":     logger.LogQuota(detail.TotalQuota),
	}
	model.RecordOperationAuditLog(
		detail.UserId,
		c.GetInt("role"),
		auditContentEN("affiliate.transfer.approved_for_user", userLogParams),
		c.ClientIP(),
		"affiliate.transfer.approved_for_user",
		userLogParams,
		auditOperatorInfo(c),
		nil,
		c,
	)
}

type rejectAffiliateTransferRequestBody struct {
	Reason string `json:"reason"`
}

func RejectAffiliateTransferRequest(c *gin.Context) {
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil {
		common.ApiError(c, err)
		return
	}
	body := rejectAffiliateTransferRequestBody{}
	_ = c.ShouldBindJSON(&body)
	detail, err := model.ReviewAffiliateTransferRequest(id, c.GetInt("id"), model.AffiliateTransferStatusRejected, body.Reason)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	recordManageAudit(c, "affiliate.transfer.reject", affiliateTransferAuditParams(detail, body.Reason))
	common.ApiSuccess(c, nil)
}

func affiliateTransferAuditParams(detail *model.AffiliateTransferRequestDetail, reason string) map[string]any {
	params := map[string]any{
		"request_id":            detail.Id,
		"target_user_id":        detail.UserId,
		"target_username":       detail.Username,
		"target_display_name":   detail.DisplayName,
		"invite_reward_quota":   detail.InviteRewardQuota,
		"recharge_rebate_quota": detail.RechargeRebateQuota,
		"total_quota":           detail.TotalQuota,
	}
	if trimmed := strings.TrimSpace(reason); trimmed != "" {
		params["reason"] = trimmed
	}
	return params
}
