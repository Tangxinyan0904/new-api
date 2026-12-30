package model

import (
	"github.com/QuantumNous/new-api/common"
	"github.com/shopspring/decimal"
	"gorm.io/gorm"
)

var (
	ErrTicketNotRefund       = common.NewMessage("Only refund tickets can clear the owner's balance")
	ErrTicketOwnerNoQuota    = common.NewMessage("The user has no balance to clear")
	ErrTicketAlreadyRefunded = common.NewMessage("This refund ticket has already been processed.")
	ErrTicketRefundChanged   = common.NewMessage("The refund balances changed. Review the updated amounts before confirming.")
)

// TicketRefundTopUp is one completed online top-up.
type TicketRefundTopUp struct {
	PaymentMethod string  `json:"payment_method"`
	Amount        float64 `json:"amount"`
	Money         float64 `json:"money"`
	CompleteTime  int64   `json:"complete_time"`
}

// Balances belong to the applicant. Only the reversal affects their inviter.
type TicketRefundPreview struct {
	Quota                 int  `json:"quota"`
	RebateBalance         int  `json:"rebate_balance"`
	ActivityQuota         int  `json:"activity_quota"`
	InviterRebateReversal int  `json:"inviter_rebate_reversal"`
	PendingReduction      int  `json:"pending_reduction"`
	CancelPendingTransfer bool `json:"cancel_pending_transfer"`
}

type TicketRefundInfo struct {
	TicketRefundPreview
	Processed bool `json:"processed"`
	// TopUpCount, TopUpAmount and TopUpMoney cover successful online top-ups:
	// how many, the amount credited and the money paid.
	TopUpCount  int64   `json:"top_up_count"`
	TopUpAmount float64 `json:"top_up_amount"`
	TopUpMoney  float64 `json:"top_up_money"`
	// LatestTopUp is the most recent successful online top-up, if any.
	LatestTopUp *TicketRefundTopUp `json:"latest_top_up"`
	// RedemptionCount and RedemptionQuota cover redeemed codes.
	RedemptionCount int64 `json:"redemption_count"`
	RedemptionQuota int64 `json:"redemption_quota"`
	// TodayQuota and WeekQuota are the quota used (consumed minus refunded)
	// since todayStart and weekStart.
	TodayQuota int64 `json:"today_quota"`
	WeekQuota  int64 `json:"week_quota"`
}

// GetTicketRefundInfo collects the refund facts of a user. weekStart must not
// be after todayStart.
func GetTicketRefundInfo(ticketID, userId int, todayStart, weekStart int64) (*TicketRefundInfo, error) {
	var user User
	if err := DB.Select("id", "quota", "inviter_id").Where("id = ?", userId).First(&user).Error; err != nil {
		return nil, err
	}
	plan, err := prepareTicketRefund(DB, ticketID, user)
	if err != nil {
		return nil, err
	}
	info := &TicketRefundInfo{TicketRefundPreview: plan.preview, Processed: plan.processed}

	var topUps struct {
		Count  int64
		Amount float64
		Money  float64
	}
	if err := DB.Model(&TopUp{}).
		Select("COUNT(*) AS count, "+
			"COALESCE(SUM(CASE WHEN payment_provider = ? AND checkout_money IS NOT NULL THEN money ELSE COALESCE(fractional_units, amount) END), 0) AS amount, "+
			"COALESCE(SUM(COALESCE(checkout_money, money)), 0) AS money", PaymentProviderStripe).
		Where("user_id = ? AND status = ?", userId, common.TopUpStatusSuccess).
		Scan(&topUps).Error; err != nil {
		return nil, err
	}
	info.TopUpCount, info.TopUpAmount, info.TopUpMoney = topUps.Count, topUps.Amount, topUps.Money
	if topUps.Count > 0 {
		var latest TopUp
		if err := DB.Where("user_id = ? AND status = ?", userId, common.TopUpStatusSuccess).
			Order("complete_time DESC, id DESC").First(&latest).Error; err != nil {
			return nil, err
		}
		info.LatestTopUp = &TicketRefundTopUp{
			PaymentMethod: latest.PaymentMethod,
			Amount:        latest.PurchasedUnits(),
			Money:         latest.PaymentAmount(),
			CompleteTime:  latest.CompleteTime,
		}
	}

	// Redeemed codes still count after an administrator deletes them.
	var redemptions struct {
		Count int64
		Quota int64
	}
	if err := DB.Unscoped().Model(&Redemption{}).
		Select("COUNT(*) AS count, COALESCE(SUM(quota), 0) AS quota").
		Where("used_user_id = ? AND status = ?", userId, common.RedemptionCodeStatusUsed).
		Scan(&redemptions).Error; err != nil {
		return nil, err
	}
	info.RedemptionCount, info.RedemptionQuota = redemptions.Count, redemptions.Quota

	var usage struct {
		Today int64
		Week  int64
	}
	if err := LOG_DB.Model(&Log{}).
		Select(
			"COALESCE(SUM(CASE WHEN created_at >= ? THEN (CASE WHEN type = ? THEN quota ELSE -quota END) ELSE 0 END), 0) AS today, "+
				"COALESCE(SUM(CASE WHEN type = ? THEN quota ELSE -quota END), 0) AS week",
			todayStart, LogTypeConsume, LogTypeConsume,
		).
		Where("user_id = ? AND created_at >= ? AND type IN ?", userId, weekStart, []int{LogTypeConsume, LogTypeRefund}).
		Scan(&usage).Error; err != nil {
		return nil, err
	}
	info.TodayQuota, info.WeekQuota = usage.Today, usage.Week
	return info, nil
}

type ticketRefundPlan struct {
	preview   TicketRefundPreview
	processed bool
	receipt   TicketRefund
	parts     []TicketRefundPart
	pending   AffiliateTransferRequest
}

func prepareTicketRefund(tx *gorm.DB, ticketID int, user User) (*ticketRefundPlan, error) {
	owner, err := loadAffiliateRechargeAccount(tx, user.Id, 0)
	if err != nil {
		return nil, err
	}
	var activity ActivityRewardAccount
	if err := tx.Where("user_id = ?", user.Id).Limit(1).Find(&activity).Error; err != nil {
		return nil, err
	}
	// Pending activity transfers have already left the available balance.
	available, err := common.WalletQuotaFromDecimalStrict(
		decimal.NewFromInt(int64(activity.WheelQuota)).Add(decimal.NewFromInt(int64(activity.CashbackQuota))),
	)
	if err != nil {
		return nil, err
	}
	plan := &ticketRefundPlan{preview: TicketRefundPreview{
		Quota: user.Quota, RebateBalance: owner.balance, ActivityQuota: available,
	}}
	result := tx.Where("ticket_id = ?", ticketID).Limit(1).Find(&plan.receipt)
	if result.Error != nil {
		return nil, result.Error
	}
	if result.RowsAffected != 0 {
		plan.processed = true
		plan.preview.InviterRebateReversal = plan.receipt.RebateQuota
		return plan, nil
	}
	plan.receipt = TicketRefund{TicketID: ticketID, UserID: user.Id, InviterID: user.InviterId, ClearedQuota: user.Quota}
	if user.InviterId <= 0 || user.InviterId == user.Id || user.Quota <= 0 {
		return plan, nil
	}
	if user.Quota > common.MaxWalletQuota {
		return nil, ErrWalletQuotaLimitExceeded
	}
	inviter, err := loadAffiliateRechargeAccount(tx, user.InviterId, user.Id)
	if err != nil {
		return nil, err
	}
	if err := tx.Where("user_id = ? AND status = ?", user.InviterId, AffiliateTransferStatusPending).
		Order("id DESC").Limit(1).Find(&plan.pending).Error; err != nil {
		return nil, err
	}
	if plan.pending.RechargeRebateQuota < 0 || plan.pending.RechargeRebateQuota > common.MaxWalletQuota {
		return nil, ErrWalletQuotaLimitExceeded
	}
	plan.parts, err = inviter.matchRefund(tx, &plan.receipt, plan.pending.RechargeRebateQuota)
	if err != nil {
		return nil, err
	}
	plan.preview.InviterRebateReversal = plan.receipt.RebateQuota
	if plan.receipt.PendingReduction > 0 {
		plan.receipt.PendingRequestID = plan.pending.Id
		plan.preview.PendingReduction = plan.receipt.PendingReduction
		plan.preview.CancelPendingTransfer = plan.receipt.PendingReduction == plan.pending.TotalQuota
	}
	return plan, nil
}

func (plan *ticketRefundPlan) commit(tx *gorm.DB, operatorID int) error {
	receipt := &plan.receipt
	receipt.OperatorID = operatorID
	receipt.CreatedAt = common.GetTimestamp()
	if err := tx.Create(receipt).Error; err != nil {
		return err
	}
	if len(plan.parts) > 0 {
		if err := tx.CreateInBatches(&plan.parts, 100).Error; err != nil {
			return err
		}
	}
	if receipt.PendingReduction == 0 {
		return nil
	}
	req := plan.pending
	if req.InviteRewardQuota < 0 || req.TotalQuota <= 0 || req.TotalQuota > common.MaxWalletQuota ||
		req.TotalQuota-req.InviteRewardQuota != req.RechargeRebateQuota || receipt.PendingReduction > req.RechargeRebateQuota {
		return ErrWalletQuotaLimitExceeded
	}
	updates := map[string]any{
		"total_quota":           req.TotalQuota - receipt.PendingReduction,
		"recharge_rebate_quota": req.RechargeRebateQuota - receipt.PendingReduction,
	}
	if receipt.PendingReduction == req.TotalQuota {
		// Keep the original amount in history, but it can no longer pay out.
		updates = map[string]any{"status": AffiliateTransferStatusCancelled, "reviewed_at": receipt.CreatedAt, "reviewed_by": operatorID}
	}
	result := tx.Model(&AffiliateTransferRequest{}).
		Where("id = ? AND user_id = ? AND status = ?", req.Id, receipt.InviterID, AffiliateTransferStatusPending).
		Where("total_quota = ? AND recharge_rebate_quota = ?", req.TotalQuota, req.RechargeRebateQuota).
		Updates(updates)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return ErrTicketRefundChanged
	}
	return nil
}

type TicketRefundResult struct {
	UserQuotaAdjustment
	Receipt TicketRefund
}

// ClearTicketOwnerQuota records the offline refund and its rebate reversal in
// the same transaction. No wallet other than the applicant's is ever updated.
func ClearTicketOwnerQuota(ticketId, operatorID, operatorRole int, expected *TicketRefundPreview) (*TicketRefundResult, error) {
	var adjustment TicketRefundResult
	err := DB.Transaction(func(tx *gorm.DB) error {
		var ticket Ticket
		if err := lockForUpdate(tx).Select("id", "user_id", "category").Where("id = ?", ticketId).First(&ticket).Error; err != nil {
			return ticketLookupError(err)
		}
		if ticket.Category != TicketCategoryRefund {
			return ErrTicketNotRefund
		}

		// Approvals lock transfer requests before user rows. Use the same
		// ordering, then serialize transfers and refunds on the inviter row.
		inviter := tx.Model(&User{}).Select("inviter_id").Where("id = ?", ticket.UserId)
		var locked []AffiliateTransferRequest
		if err := lockForUpdate(tx).Select("id").
			Where("user_id IN (?) AND status = ?", inviter, AffiliateTransferStatusPending).
			Order("id").Find(&locked).Error; err != nil {
			return err
		}
		var users []User
		if err := lockForUpdate(tx).Select("id", "inviter_id", "role", "username", "quota").
			Where("id = ? OR id IN (?)", ticket.UserId, inviter).
			Order("id").Find(&users).Error; err != nil {
			return err
		}
		var user User
		for _, row := range users {
			if row.Id == ticket.UserId {
				user = row
			}
		}
		if user.Id == 0 {
			return gorm.ErrRecordNotFound
		}
		if operatorRole != common.RoleRootUser && operatorRole <= user.Role {
			return ErrUserQuotaPermission
		}
		if user.Quota <= 0 {
			return ErrTicketOwnerNoQuota
		}
		if user.Quota > common.MaxWalletQuota {
			return ErrWalletQuotaLimitExceeded
		}
		plan, err := prepareTicketRefund(tx, ticketId, user)
		if err != nil {
			return err
		}
		if plan.processed {
			return ErrTicketAlreadyRefunded
		}
		if expected != nil && *expected != plan.preview {
			return ErrTicketRefundChanged
		}
		if plan.pending.Id > 0 && (len(locked) != 1 || locked[0].Id != plan.pending.Id) {
			return ErrTicketRefundChanged
		}

		result := tx.Model(&User{}).Where("id = ? AND quota = ?", user.Id, user.Quota).Update("quota", 0)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return ErrTicketRefundChanged
		}
		if err := plan.commit(tx, operatorID); err != nil {
			return err
		}
		adjustment = TicketRefundResult{
			UserQuotaAdjustment: UserQuotaAdjustment{UserID: user.Id, Username: user.Username, Before: user.Quota},
			Receipt:             plan.receipt,
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	// Apply only the committed difference, preserving outstanding reservations.
	if err := cacheIncrUserQuota(adjustment.UserID, -int64(adjustment.Before)); err != nil {
		common.SysError(common.LogText("failed to sync manual quota adjustment for user %d: %s", adjustment.UserID, err))
	}
	return &adjustment, nil
}
