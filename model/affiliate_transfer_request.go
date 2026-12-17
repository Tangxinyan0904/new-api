package model

import (
	"errors"
	"math"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/shopspring/decimal"
	"gorm.io/gorm"
)

const (
	affiliatePaymentOrder            = "CASE WHEN complete_time > 0 THEN complete_time ELSE create_time END ASC, COALESCE(complete_nanos, 0) ASC, id ASC"
	AffiliateTransferStatusPending   = "pending"
	AffiliateTransferStatusApproved  = "approved"
	AffiliateTransferStatusRejected  = "rejected"
	AffiliateTransferStatusCancelled = "cancelled"
)

var (
	ErrAffiliateTransferPending          = errors.New("rebate transfer request is already pending")
	ErrAffiliateTransferDailyLimit       = errors.New("daily rebate transfer request limit reached")
	ErrAffiliateTransferBelowMinimum     = errors.New("insufficient rebate quota to transfer")
	ErrAffiliateTransferNothingAvailable = errors.New("no rebate quota available to transfer")
)

type AffiliateTransferRequest struct {
	Id                       int    `json:"id"`
	UserId                   int    `json:"user_id" gorm:"index"`
	InviteRewardQuota        int    `json:"invite_reward_quota"`
	RechargeRebateQuota      int    `json:"recharge_rebate_quota"`
	TotalQuota               int    `json:"total_quota"`
	Status                   string `json:"status" gorm:"type:varchar(32);index"`
	CreatedAt                int64  `json:"created_at" gorm:"index"`
	ReviewedAt               int64  `json:"reviewed_at"`
	ReviewedBy               int    `json:"reviewed_by" gorm:"index"`
	RejectReason             string `json:"reject_reason" gorm:"type:varchar(255)"`
	RejectedQuotaForfeitedAt int64  `json:"-" gorm:"column:rejected_quota_forfeited_at"`
}

type AffiliateTransferRequestHistoryItem struct {
	Id                  int    `json:"id"`
	InviteRewardQuota   int    `json:"invite_reward_quota"`
	RechargeRebateQuota int    `json:"recharge_rebate_quota"`
	TotalQuota          int    `json:"total_quota"`
	Status              string `json:"status"`
	CreatedAt           int64  `json:"created_at"`
	ReviewedAt          int64  `json:"reviewed_at"`
	RejectReason        string `json:"reject_reason"`
}

type AffiliateInvitedUserSummary struct {
	Id          int    `json:"id"`
	DisplayName string `json:"display_name"`
}

type AffiliateRebateSummary struct {
	InvitedUsers              []AffiliateInvitedUserSummary `json:"invited_users"`
	InvitedCount              int                           `json:"invited_count"`
	TotalInvitedRechargeQuota int                           `json:"total_invited_recharge_quota"`
	InviteRewardQuota         int                           `json:"invite_reward_quota"`
	RechargeRebateQuota       int                           `json:"recharge_rebate_quota"`
	TotalPendingQuota         int                           `json:"total_pending_quota"`
	PendingRequest            *AffiliateTransferRequest     `json:"pending_request,omitempty"`
	// SubmittedToday reports that the daily request limit has been reached.
	SubmittedToday    bool    `json:"submitted_today"`
	TodayRequestCount int     `json:"today_request_count"`
	RebateEnabled     bool    `json:"rebate_enabled"`
	RebateRatePercent float64 `json:"rebate_rate_percent"`
	StartsAt          int64   `json:"starts_at"`
	EndsAt            int64   `json:"ends_at"`
	InviteeCapQuota   int     `json:"invitee_cap_quota"`
	Period            int     `json:"period"`
	MinTransferQuota  int     `json:"min_transfer_quota"`
	DailyRequestLimit int     `json:"daily_request_limit"`
	RequireApproval   bool    `json:"require_approval"`
}

type AffiliateTransferRequestListItem struct {
	AffiliateTransferRequest
	Username    string `json:"username"`
	DisplayName string `json:"display_name"`
}

type AffiliateInvitedUserDetail struct {
	Id          int    `json:"id"`
	Username    string `json:"username"`
	DisplayName string `json:"display_name"`
	CreatedAt   int64  `json:"created_at"`
	LastLoginAt int64  `json:"last_login_at"`
	IsDeleted   bool   `json:"is_deleted"`
}

type AffiliateTransferRequestDetail struct {
	AffiliateTransferRequest
	Username                  string                        `json:"username"`
	DisplayName               string                        `json:"display_name"`
	InvitedUsers              []AffiliateInvitedUserDetail  `json:"invited_users"`
	InvitedCount              int                           `json:"invited_count"`
	TotalInvitedRechargeQuota int                           `json:"total_invited_recharge_quota"`
	RechargeSources           []AffiliateRechargeSourceItem `json:"recharge_sources"`
}

type AffiliateRechargeSourceItem struct {
	InvitedUserId      int     `json:"invited_user_id"`
	InvitedDisplayName string  `json:"invited_display_name"`
	PaymentProvider    string  `json:"payment_provider"`
	PaymentMethod      string  `json:"payment_method"`
	CreditedQuota      int     `json:"credited_quota"`
	RebateQuota        int     `json:"rebate_quota"`
	RebateRatePercent  float64 `json:"rebate_rate_percent"`
	CompleteTime       int64   `json:"complete_time"`
}

func maskAffiliateDisplayName(name string) string {
	name = strings.TrimSpace(name)
	if name == "" {
		return "***"
	}
	chars := []rune(name)
	if len(chars) <= 2 {
		return string(chars[0]) + "***"
	}
	return string(chars[0]) + strings.Repeat("*", len(chars)-2) + string(chars[len(chars)-1])
}

func affiliateQuotaFromDecimal(value decimal.Decimal) (int, error) {
	// Rebate totals span many top-ups and use the same range as the wallet.
	quota, err := common.WalletQuotaFromDecimalStrict(value)
	if err != nil {
		return 0, err
	}
	if quota < 0 {
		return 0, errors.New("affiliate quota cannot be negative")
	}
	return quota, nil
}

func addAffiliateQuota(left int, right int) (int, error) {
	if left < 0 || right < 0 {
		return 0, errors.New("affiliate quota cannot be negative")
	}
	return affiliateQuotaFromDecimal(decimal.NewFromInt(int64(left)).Add(decimal.NewFromInt(int64(right))))
}

func creditedTopUpQuota(topUp TopUp) (int, error) {
	if topUp.CreditedQuota != 0 {
		if topUp.CreditedQuota < 0 || topUp.CreditedQuota > common.MaxWalletQuota {
			return 0, ErrInvalidTopUpQuota
		}
		return topUp.CreditedQuota, nil
	}
	switch topUp.PaymentProvider {
	case PaymentProviderCreem:
		return affiliateQuotaFromDecimal(decimal.NewFromInt(topUp.Amount))
	case PaymentProviderStripe:
		if math.IsNaN(topUp.Money) || math.IsInf(topUp.Money, 0) {
			return 0, errors.New("invalid top-up money")
		}
		return affiliateQuotaFromDecimal(decimal.NewFromFloat(topUp.Money).Mul(decimal.NewFromFloat(common.QuotaPerUnit)))
	default:
		return affiliateQuotaFromDecimal(decimal.NewFromInt(topUp.Amount).Mul(decimal.NewFromFloat(common.QuotaPerUnit)))
	}
}

func getAffiliateRebateSummaryWithDB(tx *gorm.DB, userId int, settings operation_setting.AffiliateSetting, now int64) (*AffiliateRebateSummary, error) {
	var user User
	if err := tx.First(&user, "id = ?", userId).Error; err != nil {
		return nil, err
	}

	var invitedUsers []User
	if err := tx.Select("id", "username", "display_name").Where("inviter_id = ?", userId).Order("id desc").Find(&invitedUsers).Error; err != nil {
		return nil, err
	}

	summaries := make([]AffiliateInvitedUserSummary, 0, len(invitedUsers))
	for _, invited := range invitedUsers {
		name := invited.DisplayName
		if name == "" {
			name = invited.Username
		}
		summaries = append(summaries, AffiliateInvitedUserSummary{Id: invited.Id, DisplayName: maskAffiliateDisplayName(name)})
	}

	account, err := loadAffiliateRechargeAccount(tx, userId, 0)
	if err != nil {
		return nil, err
	}
	// Only future recharge rebates repay a deficit. A signup reward can
	// still transfer separately, never as part of a negative request.
	pendingQuota, err := addAffiliateQuota(user.AffQuota, max(account.balance, 0))
	if err != nil {
		return nil, err
	}

	var pending AffiliateTransferRequest
	pendingRequest := (*AffiliateTransferRequest)(nil)
	if err := tx.Where("user_id = ? AND status = ?", userId, AffiliateTransferStatusPending).Order("id desc").First(&pending).Error; err == nil {
		pendingRequest = &pending
	} else if !errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, err
	}

	var todayCount int64
	if err := tx.Model(&AffiliateTransferRequest{}).Where("user_id = ? AND created_at >= ? AND status <> ?", userId, affiliateLocalDayStart(now), AffiliateTransferStatusCancelled).Count(&todayCount).Error; err != nil {
		return nil, err
	}

	return &AffiliateRebateSummary{
		InvitedUsers:              summaries,
		InvitedCount:              len(invitedUsers),
		TotalInvitedRechargeQuota: account.total,
		InviteRewardQuota:         user.AffQuota,
		RechargeRebateQuota:       account.balance,
		TotalPendingQuota:         pendingQuota,
		PendingRequest:            pendingRequest,
		SubmittedToday:            settings.DailyRequestLimit > 0 && todayCount >= int64(settings.DailyRequestLimit),
		TodayRequestCount:         int(todayCount),
		RebateEnabled:             settings.RebateEnabled,
		RebateRatePercent:         settings.RebateRatePercent,
		StartsAt:                  settings.StartsAt,
		EndsAt:                    settings.EndsAt,
		InviteeCapQuota:           settings.InviteeCapQuota,
		Period:                    max(1, settings.Period),
		MinTransferQuota:          settings.MinTransferQuota,
		DailyRequestLimit:         settings.DailyRequestLimit,
		RequireApproval:           settings.RequireApproval,
	}, nil
}

func GetAffiliateRebateSummary(userId int) (*AffiliateRebateSummary, error) {
	return getAffiliateRebateSummaryWithDB(DB, userId, operation_setting.GetAffiliateSetting(), common.GetTimestamp())
}

// CreateAffiliateTransferRequest submits every currently transferable reward.
// When approval is not required the request is approved and credited in the
// same transaction, so the returned request status is approved.
func CreateAffiliateTransferRequest(userId int) (*AffiliateTransferRequest, error) {
	settings := operation_setting.GetAffiliateSetting()
	var created AffiliateTransferRequest
	err := DB.Transaction(func(tx *gorm.DB) error {
		var user User
		if err := lockForUpdate(tx).Select("id").First(&user, "id = ?", userId).Error; err != nil {
			return err
		}

		now := common.GetTimestamp()
		summary, err := getAffiliateRebateSummaryWithDB(tx, userId, settings, now)
		if err != nil {
			return err
		}
		if summary.PendingRequest != nil {
			return ErrAffiliateTransferPending
		}
		if summary.SubmittedToday {
			return ErrAffiliateTransferDailyLimit
		}
		if summary.TotalPendingQuota <= 0 {
			return ErrAffiliateTransferNothingAvailable
		}
		if summary.TotalPendingQuota < settings.MinTransferQuota {
			return ErrAffiliateTransferBelowMinimum
		}

		created = AffiliateTransferRequest{
			UserId:              userId,
			InviteRewardQuota:   summary.InviteRewardQuota,
			RechargeRebateQuota: max(0, summary.RechargeRebateQuota),
			TotalQuota:          summary.TotalPendingQuota,
			Status:              AffiliateTransferStatusPending,
			CreatedAt:           now,
		}
		if err := tx.Create(&created).Error; err != nil {
			return err
		}
		if settings.RequireApproval {
			return nil
		}
		return approveAffiliateTransferRequestWithDB(tx, &created, 0)
	})
	if err != nil {
		return nil, err
	}
	if created.Status == AffiliateTransferStatusApproved {
		invalidateWalletSnapshot(created.UserId)
		rearmWalletQuotaReminderIfRecovered(created.UserId)
	}
	return &created, nil
}

func ListAffiliateTransferRequests(status string, pageInfo *common.PageInfo) ([]*AffiliateTransferRequestListItem, int64, error) {
	baseQuery := DB.Table("affiliate_transfer_requests").
		Joins("LEFT JOIN users ON users.id = affiliate_transfer_requests.user_id")
	if status != "" {
		baseQuery = baseQuery.Where("affiliate_transfer_requests.status = ?", status)
	}

	var total int64
	if err := baseQuery.Count(&total).Error; err != nil {
		return nil, 0, err
	}

	items := make([]*AffiliateTransferRequestListItem, 0)
	if err := baseQuery.
		Select("affiliate_transfer_requests.*, users.username, users.display_name").
		Order("affiliate_transfer_requests.id desc").
		Limit(pageInfo.GetPageSize()).
		Offset(pageInfo.GetStartIdx()).
		Scan(&items).Error; err != nil {
		return nil, 0, err
	}
	return items, total, nil
}

func ListUserAffiliateTransferRequests(userId int, pageInfo *common.PageInfo) ([]*AffiliateTransferRequestHistoryItem, int64, error) {
	baseQuery := DB.Model(&AffiliateTransferRequest{}).Where("user_id = ?", userId)

	var total int64
	if err := baseQuery.Count(&total).Error; err != nil {
		return nil, 0, err
	}

	items := make([]*AffiliateTransferRequestHistoryItem, 0)
	if err := baseQuery.
		Select("id, invite_reward_quota, recharge_rebate_quota, total_quota, status, created_at, reviewed_at, reject_reason").
		Order("id desc").
		Limit(pageInfo.GetPageSize()).
		Offset(pageInfo.GetStartIdx()).
		Scan(&items).Error; err != nil {
		return nil, 0, err
	}
	return items, total, nil
}

func GetAffiliateTransferRequestDetail(requestId int) (*AffiliateTransferRequestDetail, error) {
	var item AffiliateTransferRequestListItem
	if err := DB.Table("affiliate_transfer_requests").
		Joins("LEFT JOIN users ON users.id = affiliate_transfer_requests.user_id").
		Select("affiliate_transfer_requests.*, users.username, users.display_name").
		Where("affiliate_transfer_requests.id = ?", requestId).
		Scan(&item).Error; err != nil {
		return nil, err
	}
	if item.Id == 0 {
		return nil, gorm.ErrRecordNotFound
	}

	var invitedUsers []User
	if err := DB.Unscoped().
		Select("id", "username", "display_name", "created_at", "last_login_at", "deleted_at").
		Where("inviter_id = ?", item.UserId).
		Order("created_at DESC, id DESC").
		Find(&invitedUsers).Error; err != nil {
		return nil, err
	}

	invitedUserDetails := make([]AffiliateInvitedUserDetail, 0, len(invitedUsers))
	invitedNames := make(map[int]string, len(invitedUsers))
	invitedIds := make([]int, 0, len(invitedUsers))
	for _, invited := range invitedUsers {
		invitedUserDetails = append(invitedUserDetails, AffiliateInvitedUserDetail{
			Id:          invited.Id,
			Username:    invited.Username,
			DisplayName: invited.DisplayName,
			CreatedAt:   invited.CreatedAt,
			LastLoginAt: invited.LastLoginAt,
			IsDeleted:   invited.DeletedAt.Valid,
		})
		if invited.DeletedAt.Valid {
			continue
		}
		invitedIds = append(invitedIds, invited.Id)
		name := invited.DisplayName
		if name == "" {
			name = invited.Username
		}
		invitedNames[invited.Id] = name
	}

	sources := make([]AffiliateRechargeSourceItem, 0)
	totalRechargeQuota := 0
	requestRechargeRebateQuota := item.RechargeRebateQuota
	if requestRechargeRebateQuota > common.MaxWalletQuota {
		return nil, errors.New("affiliate rebate quota exceeds the maximum")
	}
	if len(invitedIds) > 0 && requestRechargeRebateQuota > 0 {
		var previousRechargeRebateQuota int
		if err := DB.Model(&AffiliateTransferRequest{}).
			Where("user_id = ? AND (status IN ? OR rejected_quota_forfeited_at > ?) AND (created_at < ? OR (created_at = ? AND id < ?))",
				item.UserId, []string{AffiliateTransferStatusApproved, AffiliateTransferStatusPending}, 0, item.CreatedAt, item.CreatedAt, item.Id).
			Select("COALESCE(SUM(recharge_rebate_quota), 0)").
			Scan(&previousRechargeRebateQuota).Error; err != nil {
			return nil, err
		}
		if previousRechargeRebateQuota < 0 {
			return nil, errors.New("requested affiliate rebate quota cannot be negative")
		}

		// Keep approved history intact. A pending request reduced by a
		// refund may also be backed by rewards accrued since submission.
		var reversals []struct {
			TopUpID, RebateQuota int
			RefundedAt           int64
		}
		history := DB.Table("ticket_refund_parts AS p").
			Joins("JOIN ticket_refunds AS r ON r.ticket_id = p.ticket_id").
			Where("r.inviter_id = ? AND p.rebate_quota > 0", item.UserId)
		if item.Status == AffiliateTransferStatusCancelled {
			history = history.Where("r.last_request_id < ?", item.Id)
		} else {
			history = history.Where("(r.last_request_id < ? OR r.pending_request_id = ?)", item.Id, item.Id)
		}
		if err := history.
			Select("p.top_up_id, SUM(p.rebate_quota) AS rebate_quota, MAX(r.created_at) AS refunded_at").
			Group("p.top_up_id").Scan(&reversals).Error; err != nil {
			return nil, err
		}
		reversed := make(map[int]int, len(reversals))
		cutoff := item.CreatedAt
		for _, reversal := range reversals {
			reversed[reversal.TopUpID] = reversal.RebateQuota
			cutoff = max(cutoff, reversal.RefundedAt)
		}
		timeline, err := loadAffiliateRebateRateTimeline(DB)
		if err != nil {
			return nil, err
		}
		ledger := affiliateLedger{timeline: timeline}
		var topUps []TopUp
		if err := DB.Where("user_id IN ? AND status = ?", invitedIds, common.TopUpStatusSuccess).
			Where("(CASE WHEN complete_time > 0 THEN complete_time ELSE create_time END) <= ?", cutoff).
			Order(affiliatePaymentOrder).Find(&topUps).Error; err != nil {
			return nil, err
		}
		for _, topUp := range topUps {
			creditedQuota, err := creditedTopUpQuota(topUp)
			if err != nil {
				return nil, err
			}
			if creditedQuota <= 0 {
				continue
			}
			fullRebateQuota, basisPoints, err := ledger.accrue(topUp, creditedQuota)
			if err != nil {
				return nil, err
			}
			available := fullRebateQuota - reversed[topUp.Id]
			if available <= 0 {
				continue
			}
			if previousRechargeRebateQuota >= available {
				previousRechargeRebateQuota -= available
				continue
			}
			sourceRebateQuota := available - previousRechargeRebateQuota
			previousRechargeRebateQuota = 0
			if sourceRebateQuota > requestRechargeRebateQuota {
				sourceRebateQuota = requestRechargeRebateQuota
			}
			sourceCreditedQuota := creditedQuota
			if sourceRebateQuota < fullRebateQuota {
				sourceCreditedQuota, err = affiliateQuotaFromDecimal(
					decimal.NewFromInt(int64(sourceRebateQuota)).
						Mul(decimal.NewFromInt(10000)).
						Div(decimal.NewFromInt(int64(basisPoints))),
				)
				if err != nil {
					return nil, err
				}
			}
			totalRechargeQuota, err = addAffiliateQuota(totalRechargeQuota, sourceCreditedQuota)
			if err != nil {
				return nil, err
			}
			sources = append(sources, AffiliateRechargeSourceItem{
				InvitedUserId:      topUp.UserId,
				InvitedDisplayName: invitedNames[topUp.UserId],
				PaymentProvider:    topUp.PaymentProvider,
				PaymentMethod:      topUp.PaymentMethod,
				CreditedQuota:      sourceCreditedQuota,
				RebateQuota:        sourceRebateQuota,
				RebateRatePercent:  float64(basisPoints) / 100,
				CompleteTime:       topUp.CompleteTime,
			})
			requestRechargeRebateQuota -= sourceRebateQuota
			if requestRechargeRebateQuota <= 0 {
				break
			}
		}
	}

	return &AffiliateTransferRequestDetail{
		AffiliateTransferRequest:  item.AffiliateTransferRequest,
		Username:                  item.Username,
		DisplayName:               item.DisplayName,
		InvitedUsers:              invitedUserDetails,
		InvitedCount:              len(invitedUsers),
		TotalInvitedRechargeQuota: totalRechargeQuota,
		RechargeSources:           sources,
	}, nil
}

func approveAffiliateTransferRequestWithDB(tx *gorm.DB, request *AffiliateTransferRequest, reviewerId int) error {
	if request.Status != AffiliateTransferStatusPending {
		return errors.New("request is not pending")
	}
	if request.InviteRewardQuota < 0 || request.RechargeRebateQuota < 0 || request.TotalQuota <= 0 || request.TotalQuota > common.MaxWalletQuota {
		return errors.New("invalid affiliate transfer quota")
	}

	reviewedAt := common.GetTimestamp()
	res := tx.Model(&AffiliateTransferRequest{}).
		Where("id = ? AND status = ?", request.Id, AffiliateTransferStatusPending).
		Updates(map[string]any{
			"status":        AffiliateTransferStatusApproved,
			"reviewed_at":   reviewedAt,
			"reviewed_by":   reviewerId,
			"reject_reason": "",
		})
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected != 1 {
		return errors.New("request is not pending")
	}
	request.Status = AffiliateTransferStatusApproved
	request.ReviewedAt = reviewedAt
	request.ReviewedBy = reviewerId
	request.RejectReason = ""

	if request.InviteRewardQuota > 0 {
		res = tx.Model(&User{}).
			Where("id = ? AND aff_quota >= ?", request.UserId, request.InviteRewardQuota).
			Update("aff_quota", gorm.Expr("aff_quota - ?", request.InviteRewardQuota))
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected != 1 {
			return errors.New("insufficient invitation reward quota")
		}
	}
	err := applyWalletDelta(tx, request.UserId, request.TotalQuota)
	if errors.Is(err, gorm.ErrRecordNotFound) || errors.Is(err, ErrWalletQuotaLimitExceeded) {
		return errors.New("transfer recipient does not exist or quota limit would be exceeded")
	}
	return err
}

func ApproveAffiliateTransferRequest(requestId int, reviewerId int) error {
	_, err := ReviewAffiliateTransferRequest(requestId, reviewerId, AffiliateTransferStatusApproved, "")
	return err
}

// ReviewAffiliateTransferRequest returns the actual amounts locked for review.
// A refund can reduce a pending request after the reviewer opened its details.
func ReviewAffiliateTransferRequest(requestID, reviewerID int, status, reason string) (*AffiliateTransferRequestDetail, error) {
	var detail AffiliateTransferRequestDetail
	err := DB.Transaction(func(tx *gorm.DB) error {
		request := &detail.AffiliateTransferRequest
		if err := lockForUpdate(tx).First(request, "id = ?", requestID).Error; err != nil {
			return err
		}
		if request.Status != AffiliateTransferStatusPending {
			return errors.New("request is not pending")
		}
		var user User
		if err := tx.Unscoped().Select("username", "display_name").Where("id = ?", request.UserId).Limit(1).Find(&user).Error; err != nil {
			return err
		}
		detail.Username, detail.DisplayName = user.Username, user.DisplayName
		switch status {
		case AffiliateTransferStatusApproved:
			return approveAffiliateTransferRequestWithDB(tx, request, reviewerID)
		case AffiliateTransferStatusRejected:
			return rejectAffiliateTransferRequestWithDB(tx, request, reviewerID, reason)
		default:
			return errors.New("invalid affiliate transfer status")
		}
	})
	if err != nil {
		return nil, err
	}
	if detail.Status == AffiliateTransferStatusApproved {
		invalidateWalletSnapshot(detail.UserId)
		rearmWalletQuotaReminderIfRecovered(detail.UserId)
	}
	return &detail, nil
}

func ApproveAllPendingAffiliateTransferRequests(reviewerId int) ([]*AffiliateTransferRequestDetail, error) {
	approved := make([]*AffiliateTransferRequestDetail, 0)
	err := DB.Transaction(func(tx *gorm.DB) error {
		requests := make([]AffiliateTransferRequest, 0)
		if err := lockForUpdate(tx).
			Where("status = ?", AffiliateTransferStatusPending).
			Order("id ASC").
			Find(&requests).Error; err != nil {
			return err
		}
		if len(requests) == 0 {
			return nil
		}

		userIds := make([]int, 0, len(requests))
		for _, request := range requests {
			userIds = append(userIds, request.UserId)
		}
		users := make([]User, 0, len(userIds))
		if err := tx.Select("id", "username", "display_name").Where("id IN ?", userIds).Find(&users).Error; err != nil {
			return err
		}
		usersById := make(map[int]User, len(users))
		for _, user := range users {
			usersById[user.Id] = user
		}

		for i := range requests {
			request := &requests[i]
			if err := approveAffiliateTransferRequestWithDB(tx, request, reviewerId); err != nil {
				return err
			}
			user := usersById[request.UserId]
			approved = append(approved, &AffiliateTransferRequestDetail{
				AffiliateTransferRequest: *request,
				Username:                 user.Username,
				DisplayName:              user.DisplayName,
			})
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	for _, detail := range approved {
		invalidateWalletSnapshot(detail.UserId)
		rearmWalletQuotaReminderIfRecovered(detail.UserId)
	}
	return approved, nil
}

// RejectAffiliateTransferRequest rejects a pending request. When forfeiture is
// enabled the rejected amounts are permanently consumed; otherwise they become
// available for a later request again.
func RejectAffiliateTransferRequest(requestId int, reviewerId int, reason string) error {
	_, err := ReviewAffiliateTransferRequest(requestId, reviewerId, AffiliateTransferStatusRejected, reason)
	return err
}

func rejectAffiliateTransferRequestWithDB(tx *gorm.DB, request *AffiliateTransferRequest, reviewerId int, reason string) error {
	now := common.GetTimestamp()
	updates := map[string]any{
		"status":        AffiliateTransferStatusRejected,
		"reviewed_at":   now,
		"reviewed_by":   reviewerId,
		"reject_reason": strings.TrimSpace(reason),
	}
	forfeit := operation_setting.GetAffiliateSetting().ForfeitOnReject
	if forfeit {
		updates["rejected_quota_forfeited_at"] = now
	}
	res := tx.Model(&AffiliateTransferRequest{}).
		Where("id = ? AND status = ?", request.Id, AffiliateTransferStatusPending).
		Updates(updates)
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected != 1 {
		return errors.New("request is not pending")
	}

	if forfeit && request.InviteRewardQuota > 0 {
		res = tx.Model(&User{}).
			Where("id = ? AND aff_quota >= ?", request.UserId, request.InviteRewardQuota).
			Update("aff_quota", gorm.Expr("aff_quota - ?", request.InviteRewardQuota))
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected != 1 {
			return errors.New("insufficient invitation reward quota")
		}
	}
	request.Status = AffiliateTransferStatusRejected
	request.ReviewedAt = now
	request.ReviewedBy = reviewerId
	request.RejectReason = strings.TrimSpace(reason)
	return nil
}
