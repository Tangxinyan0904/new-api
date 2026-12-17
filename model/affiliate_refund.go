package model

import (
	"github.com/QuantumNous/new-api/common"
	"github.com/shopspring/decimal"
	"gorm.io/gorm"
)

// TicketRefund is the durable receipt for a staff-confirmed wallet clearing.
// The ticket is the idempotency key even when there is no rebate to reverse.
type TicketRefund struct {
	TicketID         int `gorm:"primaryKey;autoIncrement:false"`
	UserID           int `gorm:"index;not null"`
	InviterID        int `gorm:"index;not null"`
	OperatorID       int
	CreatedAt        int64
	ClearedQuota     int
	RebateQuota      int
	PendingRequestID int
	PendingReduction int
	DebtQuota        int
	// An already approved request keeps its original payment breakdown.
	LastRequestID int
}

// CreditedQuota is the amount matched to this payment. RebateQuota is the
// reward recovered from it. When a later payment hit a cap, these can be
// different payments in the same period. Neither may be reused.
type TicketRefundPart struct {
	TicketID        int `gorm:"primaryKey;autoIncrement:false"`
	TopUpID         int `gorm:"primaryKey;autoIncrement:false"`
	CreditedQuota   int
	RateBasisPoints int
	Period          int
	RebateQuota     int
}

type affiliateRechargeAccount struct {
	total         int
	balance       int
	approved      int
	lastRequestID int
	// Populated only when calculating a particular friend's refund.
	credits []TicketRefundPart
}

// Use the same historical ledger for the invitation page, transfers and the
// refund preview, including legacy rounding across several invited accounts.
func loadAffiliateRechargeAccount(tx *gorm.DB, inviterID, refundUserID int) (affiliateRechargeAccount, error) {
	var account affiliateRechargeAccount
	timeline, err := loadAffiliateRebateRateTimeline(tx)
	if err != nil {
		return account, err
	}
	var topUps []TopUp
	invitees := tx.Model(&User{}).Select("id").Where("inviter_id = ?", inviterID)
	if err := tx.Select("id", "user_id", "credited_quota", "amount", "money", "payment_provider", "complete_time", "complete_nanos", "create_time").
		Where("user_id IN (?) AND status = ?", invitees, common.TopUpStatusSuccess).
		Order(affiliatePaymentOrder).Find(&topUps).Error; err != nil {
		return account, err
	}
	gross := 0
	earned := make(map[int]int)
	ledger := affiliateLedger{timeline: timeline}
	for _, order := range topUps {
		credited, err := creditedTopUpQuota(order)
		if err != nil {
			return account, err
		}
		account.total, err = addAffiliateQuota(account.total, credited)
		if err != nil {
			return account, err
		}
		reward, bps, err := ledger.accrue(order, credited)
		if err != nil {
			return account, err
		}
		gross, err = addAffiliateQuota(gross, reward)
		if err != nil {
			return account, err
		}
		if refundUserID > 0 && reward > 0 {
			earned[order.Id] = reward
		}
		if refundUserID > 0 && order.UserId == refundUserID && credited > 0 {
			rule := timeline.ruleAt(topUpRebateTime(order), order.CompleteNanos)
			period := rule.Period
			if order.CreditedQuota > 0 {
				period = max(1, period)
			}
			account.credits = append(account.credits, TicketRefundPart{
				TopUpID: order.Id, CreditedQuota: credited, Period: period,
				RateBasisPoints: bps, RebateQuota: reward,
			})
		}
	}
	var totals struct{ Requested, Approved, Forfeited, LastID int }
	if err := tx.Model(&AffiliateTransferRequest{}).
		Where("user_id = ?", inviterID).
		Select(`COALESCE(MAX(id), 0) AS last_id,
			COALESCE(SUM(CASE WHEN status = ? THEN recharge_rebate_quota ELSE 0 END), 0) AS approved,
			COALESCE(SUM(CASE WHEN rejected_quota_forfeited_at > 0 THEN recharge_rebate_quota ELSE 0 END), 0) AS forfeited,
			COALESCE(SUM(CASE WHEN status IN (?, ?) OR rejected_quota_forfeited_at > 0 THEN recharge_rebate_quota ELSE 0 END), 0) AS requested`,
			AffiliateTransferStatusApproved, AffiliateTransferStatusPending, AffiliateTransferStatusApproved).
		Scan(&totals).Error; err != nil {
		return account, err
	}
	var refunds struct{ Recovered, Debt int }
	if err := tx.Model(&TicketRefund{}).Where("inviter_id = ?", inviterID).
		Select(`COALESCE(SUM(CASE WHEN user_id IN (?) THEN rebate_quota ELSE 0 END), 0) AS recovered,
			COALESCE(SUM(debt_quota), 0) AS debt`, invitees).
		Scan(&refunds).Error; err != nil {
		return account, err
	}
	if totals.Approved < 0 || totals.Requested < totals.Approved || totals.Requested > common.MaxWalletQuota ||
		refunds.Recovered < 0 || refunds.Recovered > common.MaxWalletQuota || refunds.Debt < 0 || refunds.Debt > common.MaxWalletQuota {
		return account, ErrWalletQuotaLimitExceeded
	}
	account.approved = totals.Approved
	account.lastRequestID = totals.LastID
	// A deleted friend's earnings are already absent from gross. Do not
	// subtract their recovery again. Only actual payouts can create debt.
	account.balance = max(-min(totals.Approved, refunds.Debt), gross-totals.Requested-refunds.Recovered)
	if len(account.credits) > 0 && totals.Forfeited > 0 {
		forfeited, err := forfeitedRebatesByPayment(tx, inviterID, topUps, earned)
		if err != nil {
			return account, err
		}
		for i := range account.credits {
			credit := &account.credits[i]
			credit.RebateQuota -= forfeited[credit.TopUpID]
		}
	}
	return account, nil
}

// Requests consume the oldest eligible earnings first, as in the approval
// detail. A forfeiture permanently removes those earnings, so a refund must
// never recover them again from another friend's available or paid rewards.
// Both histories are loaded once, even when many requests were rejected.
func forfeitedRebatesByPayment(tx *gorm.DB, inviterID int, payments []TopUp, earned map[int]int) (map[int]int, error) {
	var requests []AffiliateTransferRequest
	if err := tx.Select("id", "created_at", "recharge_rebate_quota", "rejected_quota_forfeited_at").
		Where("user_id = ? AND (status = ? OR rejected_quota_forfeited_at > 0) AND recharge_rebate_quota > 0", inviterID, AffiliateTransferStatusApproved).
		Order("created_at, id").Find(&requests).Error; err != nil {
		return nil, err
	}
	var recoveries []struct {
		TopUpID, RebateQuota, AfterRequest int
		CreatedAt                          int64
	}
	if err := tx.Table("ticket_refund_parts AS p").
		Joins("JOIN ticket_refunds AS r ON r.ticket_id = p.ticket_id").
		Where("r.inviter_id = ? AND p.rebate_quota > 0", inviterID).
		Select(`p.top_up_id, p.rebate_quota, r.created_at,
			CASE WHEN r.pending_request_id > 0 THEN r.pending_request_id - 1 ELSE r.last_request_id END AS after_request`).
		Order("after_request").Scan(&recoveries).Error; err != nil {
		return nil, err
	}
	forfeited := make(map[int]int)
	next, consumed := 0, 0
	for _, request := range requests {
		if request.RejectedQuotaForfeitedAt == 0 {
			consumed += request.RechargeRebateQuota
			continue
		}
		cutoff := request.CreatedAt
		for len(recoveries) > 0 && recoveries[0].AfterRequest < request.Id {
			r := recoveries[0]
			recoveries = recoveries[1:]
			cutoff = max(cutoff, r.CreatedAt)
			if remaining, ok := earned[r.TopUpID]; ok {
				if remaining == 0 {
					// This source is behind the cursor. A previous payout
					// now uses the next available earnings instead.
					consumed += r.RebateQuota
				} else {
					earned[r.TopUpID] = max(0, remaining-r.RebateQuota)
				}
			}
		}
		left := request.RechargeRebateQuota
		for left > 0 && next < len(payments) && topUpRebateTime(payments[next]) <= cutoff {
			id := payments[next].Id
			if consumed >= earned[id] {
				consumed -= earned[id]
				earned[id] = 0
				next++
				continue
			}
			amount := min(left, earned[id]-consumed)
			forfeited[id] += amount
			consumed += amount
			left -= amount
		}
		consumed += left
	}
	return forfeited, nil
}

// Legacy payments round the aggregate per rate. Campaigns carry fractions
// within a period and round down, as in affiliateLedger.accrue.
type refundRebateGroup struct {
	period, legacyRate int
}

func (part TicketRefundPart) group() refundRebateGroup {
	if part.Period == 0 {
		return refundRebateGroup{legacyRate: part.RateBasisPoints}
	}
	return refundRebateGroup{period: part.Period}
}

// Match the remaining wallet credit newest first. Each period is bounded
// by what this friend actually earned. A capped later payment still uses
// its original rate when part of that period's credit is refunded.
func (account *affiliateRechargeAccount) matchRefund(tx *gorm.DB, refund *TicketRefund, pending int) ([]TicketRefundPart, error) {
	if len(account.credits) == 0 {
		return nil, nil
	}
	var previous []TicketRefundPart
	receipts := tx.Model(&TicketRefund{}).Select("ticket_id").Where("user_id = ?", refund.UserID)
	if err := tx.Where("ticket_id IN (?)", receipts).Find(&previous).Error; err != nil {
		return nil, err
	}
	type groupBalance struct {
		available, reverse int
		raw                decimal.Decimal
	}
	groups := make(map[refundRebateGroup]*groupBalance)
	prior := make(map[int]TicketRefundPart)
	for _, credit := range account.credits {
		key := credit.group()
		if groups[key] == nil {
			groups[key] = &groupBalance{}
		}
		groups[key].available += credit.RebateQuota
	}
	for _, part := range previous {
		var err error
		used := prior[part.TopUpID]
		used.CreditedQuota, err = addAffiliateQuota(used.CreditedQuota, part.CreditedQuota)
		if err != nil {
			return nil, err
		}
		used.RebateQuota, err = addAffiliateQuota(used.RebateQuota, part.RebateQuota)
		if err != nil {
			return nil, err
		}
		prior[part.TopUpID] = used
		if group := groups[part.group()]; group != nil {
			group.available -= part.RebateQuota
			group.raw = group.raw.Add(part.rawRebate())
		}
	}
	// A forfeited rejection was never paid. Even if a prior approval was
	// refunded, the outstanding negative balance cannot exceed payouts.
	remaining := refund.ClearedQuota
	room := min(common.MaxWalletQuota, account.balance+pending+account.approved)
	amounts := make(map[int]int)
	for i := len(account.credits) - 1; i >= 0 && remaining > 0; i-- {
		credit := account.credits[i]
		amount := min(remaining, credit.CreditedQuota-prior[credit.TopUpID].CreditedQuota)
		if amount <= 0 {
			continue
		}
		remaining -= amount
		amounts[credit.TopUpID] = amount
		credit.CreditedQuota = amount
		group := groups[credit.group()]
		before := group.raw
		group.raw = before.Add(credit.rawRebate())
		delta := group.raw.Floor().Sub(before.Floor())
		if credit.Period == 0 {
			delta = group.raw.Round(0).Sub(before.Round(0))
		}
		quota, err := affiliateQuotaFromDecimal(delta)
		if err != nil {
			return nil, err
		}
		quota = min(quota, max(0, group.available), room)
		group.available -= quota
		group.reverse += quota
		room -= quota
		refund.RebateQuota += quota
	}
	// Assign each reversal to actual earned rewards so a later transfer's
	// list of source payments cannot include a refunded reward.
	var parts []TicketRefundPart
	for i := len(account.credits) - 1; i >= 0; i-- {
		part := account.credits[i]
		part.TicketID = refund.TicketID
		part.CreditedQuota = amounts[part.TopUpID]
		group := groups[part.group()]
		part.RebateQuota = min(group.reverse, max(0, part.RebateQuota-prior[part.TopUpID].RebateQuota))
		group.reverse -= part.RebateQuota
		if part.CreditedQuota > 0 || part.RebateQuota > 0 {
			parts = append(parts, part)
		}
	}
	refund.LastRequestID = account.lastRequestID
	outstanding := max(0, refund.RebateQuota-max(account.balance, 0))
	refund.PendingReduction = min(pending, outstanding)
	refund.DebtQuota = outstanding - refund.PendingReduction
	return parts, nil
}

func (part TicketRefundPart) rawRebate() decimal.Decimal {
	return decimal.NewFromInt(int64(part.CreditedQuota)).Mul(decimal.NewFromInt(int64(part.RateBasisPoints))).Shift(-4)
}
