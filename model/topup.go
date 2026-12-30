package model

import (
	"errors"
	"fmt"
	"maps"
	"math"
	"strconv"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/logger"

	"github.com/shopspring/decimal"
	"gorm.io/gorm"
)

type TopUp struct {
	Id     int   `json:"id"`
	UserId int   `json:"user_id" gorm:"index"`
	Amount int64 `json:"amount"`
	// Exact wallet credit agreed at checkout. NULL keeps pre-upgrade orders
	// on their original provider-specific conversion.
	CreditQuota *int `json:"-" gorm:"type:bigint"`
	// Only needed for purchases that the legacy integer Amount cannot represent.
	// This is for display. Settlement always uses CreditQuota for these rows.
	FractionalUnits *float64 `json:"-"`
	Money           float64  `json:"money"`
	// Stripe's Money holds credited units for older fulfillment nodes. Keep
	// the local-currency checkout price separate so they cannot credit it.
	CheckoutMoney   *float64 `json:"-"`
	TradeNo         string   `json:"trade_no" gorm:"unique;type:varchar(255);index"`
	PaymentMethod   string   `json:"payment_method" gorm:"type:varchar(50)"`
	PaymentProvider string   `json:"payment_provider" gorm:"type:varchar(50);default:''"`
	CreateTime      int64    `json:"create_time"`
	CompleteTime    int64    `json:"complete_time"`
	Status          string   `json:"status"`
	// Preserve both ordering within a second and the actual wallet credit.
	// Rows created before activity periods keep their legacy conversion.
	CompleteNanos int `json:"-"`
	CreditedQuota int `json:"-"`
}

const (
	PaymentMethodStripe       = "stripe"
	PaymentMethodCreem        = "creem"
	PaymentMethodWaffo        = "waffo"
	PaymentMethodWaffoPancake = "waffo_pancake"
	PaymentMethodBalance      = "balance"
)

const (
	PaymentProviderEpay         = "epay"
	PaymentProviderStripe       = "stripe"
	PaymentProviderCreem        = "creem"
	PaymentProviderWaffo        = "waffo"
	PaymentProviderWaffoPancake = "waffo_pancake"
	PaymentProviderBalance      = "balance"
)

var (
	ErrPaymentMethodMismatch = errors.New("payment method mismatch")
	ErrTopUpNotFound         = errors.New("topup not found")
	ErrTopUpStatusInvalid    = errors.New("topup status invalid")
	// The quota errors reach the web console, so they carry message keys.
	ErrInvalidTopUpQuota        error = common.NewMessage("Invalid top-up quota")
	ErrTopUpQuotaLimitExceeded  error = common.NewMessage("Top-up quota limit exceeded")
	ErrWalletQuotaLimitExceeded error = common.NewMessage("Wallet quota limit exceeded")
)

const pendingStripePrefix = "stripe_init_"

func NewPendingStripeTradeNo() string {
	return pendingStripePrefix + common.GetUUID()
}

// FinalizeStripeCheckout replaces the local reservation with the hash of the
// Stripe-created session. A failed session has no payable URL. The guarded
// write cannot rebind an existing session or overwrite a concurrent decision.
func FinalizeStripeCheckout[T TopUp | SubscriptionOrder](order *T, pending, tradeNo string) error {
	if !strings.HasPrefix(pending, pendingStripePrefix) {
		return ErrTopUpStatusInvalid
	}
	field, value := "trade_no", tradeNo
	if tradeNo == "" {
		field, value = "status", common.TopUpStatusFailed
	}
	result := DB.Model(order).
		Where("trade_no = ? AND payment_provider = ? AND status = ?", pending, PaymentProviderStripe, common.TopUpStatusPending).
		Update(field, value)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return ErrTopUpStatusInvalid
	}
	return nil
}

// creditedQuota returns the wallet quota a completed order adds. Without a snapshot, Creem orders
// store the product quota in Amount, Stripe orders store the charged amount
// after the group ratio in Money, and the other providers store purchased
// units in Amount.
//
// Orders created before PaymentProvider existed need care. Stripe and Creem
// both used "ref_" trade numbers, and early Creem orders left PaymentMethod
// empty, so a "ref_" order without a native PaymentMethod is ambiguous and
// fails closed. Legacy epay orders ("USR" trade numbers) could carry any
// PaymentMethod, including "stripe" or "creem", so PaymentMethod only selects
// a native provider for "ref_" orders.
func (topUp *TopUp) creditedQuota(unit decimal.Decimal) (int, error) {
	if topUp.CreditQuota != nil {
		if *topUp.CreditQuota <= 0 || *topUp.CreditQuota > common.MaxWalletQuota {
			return 0, ErrInvalidTopUpQuota
		}
		return *topUp.CreditQuota, nil
	}
	provider := topUp.PaymentProvider
	if provider == "" && strings.HasPrefix(topUp.TradeNo, "ref_") {
		if topUp.PaymentMethod != PaymentMethodCreem && topUp.PaymentMethod != PaymentMethodStripe {
			return 0, ErrInvalidTopUpQuota
		}
		provider = topUp.PaymentMethod
	}

	quotaPerUnitValid := unit.IsPositive()
	var amount decimal.Decimal
	switch provider {
	case PaymentProviderCreem:
		if topUp.Amount <= 0 {
			return 0, ErrInvalidTopUpQuota
		}
		amount = decimal.NewFromInt(topUp.Amount)
	case PaymentProviderStripe:
		if !quotaPerUnitValid || !(topUp.Money > 0) || math.IsInf(topUp.Money, 0) {
			return 0, ErrInvalidTopUpQuota
		}
		amount = decimal.NewFromFloat(topUp.Money).Mul(unit)
	default:
		if !quotaPerUnitValid || topUp.Amount <= 0 {
			return 0, ErrInvalidTopUpQuota
		}
		amount = decimal.NewFromInt(topUp.Amount).Mul(unit)
	}

	quota, err := common.WalletQuotaFromDecimalStrict(amount)
	if err != nil || quota <= 0 {
		return 0, ErrInvalidTopUpQuota
	}
	return quota, nil
}

// PurchasedUnits returns the amount shown in payment history and refund tickets.
// New Stripe orders keep credited units in Money for older fulfillment nodes.
func (topUp *TopUp) PurchasedUnits() float64 {
	if topUp.PaymentProvider == PaymentProviderStripe && topUp.CheckoutMoney != nil {
		return topUp.Money
	}
	if topUp.FractionalUnits != nil {
		return *topUp.FractionalUnits
	}
	return float64(topUp.Amount)
}

// PaymentAmount returns the price at checkout, before any Stripe promotion codes.
func (topUp *TopUp) PaymentAmount() float64 {
	if topUp.CheckoutMoney != nil {
		return *topUp.CheckoutMoney
	}
	return topUp.Money
}

func (topUp *TopUp) Insert() error {
	if topUp.Status != common.TopUpStatusPending {
		return DB.Create(topUp).Error
	}
	return createPaymentOrder(topUp.UserId, func(tx *gorm.DB) error { return tx.Create(topUp).Error })
}

// walletQuotaUnit snapshots the conversion once for both wallet settlement
// and its USD-denominated wheel progress. An invalid unit cannot earn quota.
func walletQuotaUnit() decimal.Decimal {
	common.OptionMapRWMutex.RLock()
	unit := common.QuotaPerUnit
	common.OptionMapRWMutex.RUnlock()
	if unit <= 0 || math.IsNaN(unit) || math.IsInf(unit, 0) {
		return decimal.Zero
	}
	return decimal.NewFromFloat(unit)
}

func topUpQuotaMaxCurrent(creditedQuota int) (int, error) {
	if creditedQuota <= 0 || creditedQuota > common.MaxWalletQuota {
		return 0, ErrInvalidTopUpQuota
	}
	return common.MaxWalletQuota - creditedQuota, nil
}

// ValidateTopUpQuotaCapacity performs the user-facing pre-payment check. The
// settlement path repeats the same invariant with an atomic conditional
// update, because the wallet balance can change after checkout creation.
func ValidateTopUpQuotaCapacity(userId int, creditedQuota int) error {
	maxCurrentQuota, err := topUpQuotaMaxCurrent(creditedQuota)
	if err != nil {
		return err
	}

	var user User
	if err := DB.Select("quota").Where("id = ?", userId).First(&user).Error; err != nil {
		return err
	}
	if user.Quota > maxCurrentQuota {
		return ErrTopUpQuotaLimitExceeded
	}
	return nil
}

// creditTopUpQuota atomically enforces the wallet ceiling while adding quota.
// Keeping the predicate and increment in one UPDATE prevents two
// concurrent callbacks from both passing a separate read/check.
func creditTopUpQuota(tx *gorm.DB, userId int, creditedQuota int, updates map[string]any) error {
	maxCurrentQuota, err := topUpQuotaMaxCurrent(creditedQuota)
	if err != nil {
		return err
	}

	updateFields := make(map[string]any, len(updates)+1)
	maps.Copy(updateFields, updates)
	updateFields["quota"] = gorm.Expr("quota + ?", creditedQuota)

	result := tx.Model(&User{}).
		Where("id = ? AND quota <= ?", userId, maxCurrentQuota).
		Updates(updateFields)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 1 {
		return nil
	}

	var count int64
	if err := tx.Model(&User{}).Where("id = ?", userId).Count(&count).Error; err != nil {
		return err
	}
	if count == 0 {
		return gorm.ErrRecordNotFound
	}
	return ErrTopUpQuotaLimitExceeded
}

// All online providers finalize the pending order and credit its wallet
// and wheel progress in the same transaction, including manual completion.
func creditOnlineTopUp(tx *gorm.DB, order *TopUp, creditedQuota int, unit decimal.Decimal, updates map[string]any) error {
	now := time.Now()
	order.CompleteTime, order.CompleteNanos = now.Unix(), now.Nanosecond()
	order.CreditedQuota = creditedQuota
	order.Status = common.TopUpStatusSuccess
	if err := tx.Save(order).Error; err != nil {
		return err
	}
	if err := creditWheelProgress(tx, order, creditedQuota, unit); err != nil {
		return err
	}
	return creditTopUpQuota(tx, order.UserId, creditedQuota, updates)
}

func (topUp *TopUp) Update() error {
	var err error
	err = DB.Save(topUp).Error
	return err
}

func GetTopUpById(id int) *TopUp {
	var topUp *TopUp
	var err error
	err = DB.Where("id = ?", id).First(&topUp).Error
	if err != nil {
		return nil
	}
	return topUp
}

func GetTopUpByTradeNo(tradeNo string) *TopUp {
	order, _ := FindTopUpByTradeNo(tradeNo)
	return order
}

// FindTopUpByTradeNo returns (nil, nil) for a missing order and
// preserves database errors so webhook callers can request redelivery.
func FindTopUpByTradeNo(tradeNo string) (*TopUp, error) {
	if tradeNo == "" {
		return nil, nil
	}
	var order TopUp
	err := DB.Where("trade_no = ?", tradeNo).First(&order).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &order, nil
}

func UpdatePendingTopUpStatus(tradeNo string, expectedPaymentProvider string, targetStatus string) error {
	if tradeNo == "" {
		return errors.New("payment order number not provided")
	}

	refCol := "`trade_no`"
	if common.UsingMainDatabase(common.DatabaseTypePostgreSQL) {
		refCol = `"trade_no"`
	}

	return DB.Transaction(func(tx *gorm.DB) error {
		topUp := &TopUp{}
		if err := lockForUpdate(tx).Where(refCol+" = ?", tradeNo).First(topUp).Error; err != nil {
			return ErrTopUpNotFound
		}
		if expectedPaymentProvider != "" && topUp.PaymentProvider != expectedPaymentProvider {
			return ErrPaymentMethodMismatch
		}
		if topUp.Status != common.TopUpStatusPending {
			return ErrTopUpStatusInvalid
		}

		topUp.Status = targetStatus
		return tx.Save(topUp).Error
	})
}

// RechargeEpay 原子完成易支付订单：订单行锁、状态校验、成功更新与用户额度增加
// 在同一个事务内完成，因此同一订单的并发/重复回调（包括多实例部署下）最多充值一次。
// alreadyDone=true 表示订单此前已完成，本次为幂等重复回调。
// 进程内的 LockOrder 只是优化，正确性由本函数的数据库行锁保证。
func RechargeEpay(tradeNo string, actualPaymentMethod string, callerIp string) (alreadyDone bool, err error) {
	if tradeNo == "" {
		return false, errors.New("payment order number not provided")
	}

	refCol := "`trade_no`"
	if common.UsingMainDatabase(common.DatabaseTypePostgreSQL) {
		refCol = `"trade_no"`
	}

	var quotaToAdd int
	topUp := &TopUp{}
	err = DB.Transaction(func(tx *gorm.DB) error {
		if err := lockForUpdate(tx).Where(refCol+" = ?", tradeNo).First(topUp).Error; err != nil {
			return ErrTopUpNotFound
		}
		if topUp.PaymentProvider != PaymentProviderEpay {
			return ErrPaymentMethodMismatch
		}
		if topUp.Status == common.TopUpStatusSuccess {
			alreadyDone = true
			return nil
		}
		if topUp.Status != common.TopUpStatusPending {
			return ErrTopUpStatusInvalid
		}
		if actualPaymentMethod != "" && topUp.PaymentMethod != actualPaymentMethod {
			topUp.PaymentMethod = actualPaymentMethod
		}
		unit := walletQuotaUnit()
		var quotaErr error
		quotaToAdd, quotaErr = topUp.creditedQuota(unit)
		if quotaErr != nil {
			return quotaErr
		}
		return creditOnlineTopUp(tx, topUp, quotaToAdd, unit, nil)
	})
	if err != nil {
		if !errors.Is(err, ErrTopUpNotFound) && !errors.Is(err, ErrPaymentMethodMismatch) && !errors.Is(err, ErrTopUpStatusInvalid) {
			common.SysError(common.LogText("epay topup failed: %s", err.Error()))
		}
		return false, err
	}
	if alreadyDone {
		return true, nil
	}
	syncCreditUserQuotaCache(topUp.UserId, quotaToAdd, common.LogText("epay topup"))

	common.SysLog(common.LogText("Epay top-up succeeded trade_no=%s user_id=%d quota_to_add=%d money=%.2f", topUp.TradeNo, topUp.UserId, quotaToAdd, topUp.Money))
	RecordTopupLog(topUp.UserId, common.NewMessage("Online top-up succeeded, amount added: {{quota}}, payment amount: {{amount}}", map[string]any{"quota": logger.FormatQuota(quotaToAdd), "amount": fmt.Sprintf("%f", topUp.Money)}), callerIp, topUp.PaymentMethod, PaymentProviderEpay)
	return false, nil
}

func Recharge(referenceId string, customerId string, callerIp string) (err error) {
	if referenceId == "" {
		return errors.New("payment order number not provided")
	}

	var quota int
	topUp := &TopUp{}

	refCol := "`trade_no`"
	if common.UsingMainDatabase(common.DatabaseTypePostgreSQL) {
		refCol = `"trade_no"`
	}

	err = DB.Transaction(func(tx *gorm.DB) error {
		err := lockForUpdate(tx).Where(refCol+" = ?", referenceId).First(topUp).Error
		if err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrTopUpNotFound
			}
			return err
		}

		if topUp.PaymentProvider != PaymentProviderStripe {
			return ErrPaymentMethodMismatch
		}

		// Stripe can retry a successful checkout if its acknowledgement was lost.
		if topUp.Status == common.TopUpStatusSuccess {
			return nil
		}
		if topUp.Status != common.TopUpStatusPending {
			return ErrTopUpStatusInvalid
		}

		unit := walletQuotaUnit()
		quota, err = topUp.creditedQuota(unit)
		if err != nil {
			return err
		}
		return creditOnlineTopUp(tx, topUp, quota, unit, map[string]any{
			"stripe_customer": customerId,
		})
	})

	if err != nil {
		return err
	}
	if quota == 0 {
		// Already fulfilled. Do not repeat the cache credit or the audit log.
		return nil
	}
	syncCreditUserQuotaCache(topUp.UserId, quota, common.LogText("stripe topup"))

	paid := float64(topUp.Amount)
	if topUp.CheckoutMoney != nil {
		paid = *topUp.CheckoutMoney
	}
	RecordTopupLog(topUp.UserId, common.NewMessage("Online top-up succeeded, amount added: {{quota}}, payment amount: {{amount}}", map[string]any{
		"quota": logger.FormatQuota(quota), "amount": paid,
	}), callerIp, topUp.PaymentMethod, PaymentMethodStripe)

	return nil
}

// topUpQueryWindowSeconds 限制充值记录查询的时间窗口（秒）。
const topUpQueryWindowSeconds int64 = 30 * 24 * 60 * 60

// topUpQueryCutoff 返回允许查询的最早 create_time（秒级 Unix 时间戳）。
func topUpQueryCutoff() int64 {
	return common.GetTimestamp() - topUpQueryWindowSeconds
}

func GetUserTopUps(userId int, pageInfo *common.PageInfo) (topups []*TopUp, total int64, err error) {
	// Start transaction
	tx := DB.Begin()
	if tx.Error != nil {
		return nil, 0, tx.Error
	}
	defer func() {
		if r := recover(); r != nil {
			tx.Rollback()
		}
	}()

	cutoff := topUpQueryCutoff()

	// Get total count within transaction
	err = tx.Model(&TopUp{}).Where("user_id = ? AND create_time >= ?", userId, cutoff).Count(&total).Error
	if err != nil {
		tx.Rollback()
		return nil, 0, err
	}

	// Get paginated topups within same transaction
	err = tx.Where("user_id = ? AND create_time >= ?", userId, cutoff).Order("id desc").Limit(pageInfo.GetPageSize()).Offset(pageInfo.GetStartIdx()).Find(&topups).Error
	if err != nil {
		tx.Rollback()
		return nil, 0, err
	}

	// Commit transaction
	if err = tx.Commit().Error; err != nil {
		return nil, 0, err
	}

	return topups, total, nil
}

// GetAllTopUps 获取全平台的充值记录（管理员使用，不限制时间窗口）
func GetAllTopUps(pageInfo *common.PageInfo) (topups []*TopUp, total int64, err error) {
	tx := DB.Begin()
	if tx.Error != nil {
		return nil, 0, tx.Error
	}
	defer func() {
		if r := recover(); r != nil {
			tx.Rollback()
		}
	}()

	if err = tx.Model(&TopUp{}).Count(&total).Error; err != nil {
		tx.Rollback()
		return nil, 0, err
	}

	if err = tx.Order("id desc").Limit(pageInfo.GetPageSize()).Offset(pageInfo.GetStartIdx()).Find(&topups).Error; err != nil {
		tx.Rollback()
		return nil, 0, err
	}

	if err = tx.Commit().Error; err != nil {
		return nil, 0, err
	}

	return topups, total, nil
}

// searchTopUpCountHardLimit 搜索充值记录时 COUNT 的安全上限，
// 防止对超大表执行无界 COUNT 触发 DoS。
const searchTopUpCountHardLimit = 10000

// SearchUserTopUps 按订单号搜索某用户的充值记录
func SearchUserTopUps(userId int, keyword string, pageInfo *common.PageInfo) (topups []*TopUp, total int64, err error) {
	tx := DB.Begin()
	if tx.Error != nil {
		return nil, 0, tx.Error
	}
	defer func() {
		if r := recover(); r != nil {
			tx.Rollback()
		}
	}()

	query := tx.Model(&TopUp{}).Where("user_id = ? AND create_time >= ?", userId, topUpQueryCutoff())
	if keyword != "" {
		pattern, perr := sanitizeLikePattern(keyword)
		if perr != nil {
			tx.Rollback()
			return nil, 0, perr
		}
		query = query.Where("trade_no LIKE ? ESCAPE '!'", pattern)
	}

	if err = query.Limit(searchTopUpCountHardLimit).Count(&total).Error; err != nil {
		tx.Rollback()
		common.SysError(common.LogText("failed to count search topups: %s", err.Error()))
		return nil, 0, common.NewMessage("Failed to search top-up records")
	}

	if err = query.Order("id desc").Limit(pageInfo.GetPageSize()).Offset(pageInfo.GetStartIdx()).Find(&topups).Error; err != nil {
		tx.Rollback()
		common.SysError(common.LogText("failed to search topups: %s", err.Error()))
		return nil, 0, common.NewMessage("Failed to search top-up records")
	}

	if err = tx.Commit().Error; err != nil {
		return nil, 0, err
	}
	return topups, total, nil
}

// TopUpFilter narrows the admin top-up list. Empty fields do not filter.
type TopUpFilter struct {
	// Keyword matches trade_no exactly, or as a LIKE pattern when it holds %.
	Keyword string
	Status  string
	// User is a user ID or an exact username.
	User string
}

// SearchAllTopUps 按订单号、状态和用户搜索全平台充值记录（管理员使用，不限制时间窗口）
func SearchAllTopUps(filter TopUpFilter, pageInfo *common.PageInfo) (topups []*TopUp, total int64, err error) {
	tx := DB.Begin()
	if tx.Error != nil {
		return nil, 0, tx.Error
	}
	defer func() {
		if r := recover(); r != nil {
			tx.Rollback()
		}
	}()

	query := tx.Model(&TopUp{})
	if filter.Keyword != "" {
		pattern, perr := sanitizeLikePattern(filter.Keyword)
		if perr != nil {
			tx.Rollback()
			return nil, 0, perr
		}
		query = query.Where("trade_no LIKE ? ESCAPE '!'", pattern)
	}
	if filter.Status != "" {
		query = query.Where("status = ?", filter.Status)
	}
	if filter.User != "" {
		// Deleted users still own their orders, so their usernames match too.
		usernameIds := DB.Unscoped().Model(&User{}).Select("id").Where("username = ?", filter.User)
		if userId, convErr := strconv.Atoi(filter.User); convErr == nil {
			query = query.Where("user_id = ? OR user_id IN (?)", userId, usernameIds)
		} else {
			query = query.Where("user_id IN (?)", usernameIds)
		}
	}

	if err = query.Limit(searchTopUpCountHardLimit).Count(&total).Error; err != nil {
		tx.Rollback()
		common.SysError(common.LogText("failed to count search topups: %s", err.Error()))
		return nil, 0, common.NewMessage("Failed to search top-up records")
	}

	if err = query.Order("id desc").Limit(pageInfo.GetPageSize()).Offset(pageInfo.GetStartIdx()).Find(&topups).Error; err != nil {
		tx.Rollback()
		common.SysError(common.LogText("failed to search topups: %s", err.Error()))
		return nil, 0, common.NewMessage("Failed to search top-up records")
	}

	if err = tx.Commit().Error; err != nil {
		return nil, 0, err
	}
	return topups, total, nil
}

// ManualCompleteTopUp 管理员手动完成订单并给用户充值
func ManualCompleteTopUp(tradeNo string, callerIp string) error {
	if tradeNo == "" {
		return common.NewMessage("Order number not provided")
	}

	refCol := "`trade_no`"
	if common.UsingMainDatabase(common.DatabaseTypePostgreSQL) {
		refCol = `"trade_no"`
	}

	var userId int
	var quotaToAdd int
	var payMoney float64
	var paymentMethod string

	err := DB.Transaction(func(tx *gorm.DB) error {
		topUp := &TopUp{}
		// 行级锁，避免并发补单
		if err := lockForUpdate(tx).Where(refCol+" = ?", tradeNo).First(topUp).Error; err != nil {
			return common.NewMessage("Top-up order does not exist")
		}

		// 幂等处理：已成功直接返回
		if topUp.Status == common.TopUpStatusSuccess {
			return nil
		}

		if topUp.Status != common.TopUpStatusPending {
			return common.NewMessage("Order is not pending payment and cannot be completed")
		}

		// 与各支付渠道回调共用同一额度换算，避免补单与回调入账不一致
		unit := walletQuotaUnit()
		var quotaErr error
		quotaToAdd, quotaErr = topUp.creditedQuota(unit)
		if quotaErr != nil {
			return quotaErr
		}

		if err := creditOnlineTopUp(tx, topUp, quotaToAdd, unit, nil); err != nil {
			return err
		}

		userId = topUp.UserId
		payMoney = topUp.PaymentAmount()
		paymentMethod = topUp.PaymentMethod
		return nil
	})

	if err != nil {
		return err
	}

	// 事务外记录日志，避免阻塞
	syncCreditUserQuotaCache(userId, quotaToAdd, common.LogText("manual topup"))
	RecordTopupLog(userId, common.NewMessage("Administrator completed the order, amount added: {{quota}}, payment amount: {{amount}}", map[string]any{"quota": logger.FormatQuota(quotaToAdd), "amount": fmt.Sprintf("%f", payMoney)}), callerIp, paymentMethod, "admin")
	return nil
}
func RechargeCreem(referenceId string, customerEmail string, customerName string, callerIp string) (err error) {
	if referenceId == "" {
		return errors.New("payment order number not provided")
	}

	var quota int
	topUp := &TopUp{}

	refCol := "`trade_no`"
	if common.UsingMainDatabase(common.DatabaseTypePostgreSQL) {
		refCol = `"trade_no"`
	}

	err = DB.Transaction(func(tx *gorm.DB) error {
		err := lockForUpdate(tx).Where(refCol+" = ?", referenceId).First(topUp).Error
		if err != nil {
			return errors.New("top-up order not found")
		}

		if topUp.PaymentProvider != PaymentProviderCreem {
			return ErrPaymentMethodMismatch
		}

		if topUp.Status != common.TopUpStatusPending {
			return errors.New("invalid top-up order status")
		}

		unit := walletQuotaUnit()
		quota, err = topUp.creditedQuota(unit)
		if err != nil {
			return err
		}

		// 构建更新字段，优先使用邮箱，如果邮箱为空则使用用户名
		updateFields := map[string]any{}

		// 如果有客户邮箱，尝试更新用户邮箱（仅当用户邮箱为空时）
		if customerEmail != "" {
			// 先检查用户当前邮箱是否为空
			var user User
			err = tx.Where("id = ?", topUp.UserId).First(&user).Error
			if err != nil {
				return err
			}

			// 如果用户邮箱为空，则更新为支付时使用的邮箱
			if user.Email == "" {
				updateFields["email"] = customerEmail
			}
		}

		return creditOnlineTopUp(tx, topUp, quota, unit, updateFields)
	})

	if err != nil {
		common.SysError(common.LogText("creem topup failed: %s", err.Error()))
		return errors.New("top-up failed")
	}
	syncCreditUserQuotaCache(topUp.UserId, quota, common.LogText("creem topup"))

	RecordTopupLog(topUp.UserId, common.NewMessage("{{provider}} top-up succeeded, amount added: {{quota}}, payment amount: {{amount}}", map[string]any{"provider": "Creem", "quota": quota, "amount": fmt.Sprintf("%.2f", topUp.Money)}), callerIp, topUp.PaymentMethod, PaymentMethodCreem)

	return nil
}

func RechargeWaffo(tradeNo string, callerIp string) (err error) {
	if tradeNo == "" {
		return errors.New("payment order number not provided")
	}

	var quotaToAdd int
	topUp := &TopUp{}

	refCol := "`trade_no`"
	if common.UsingMainDatabase(common.DatabaseTypePostgreSQL) {
		refCol = `"trade_no"`
	}

	err = DB.Transaction(func(tx *gorm.DB) error {
		err := lockForUpdate(tx).Where(refCol+" = ?", tradeNo).First(topUp).Error
		if err != nil {
			return errors.New("top-up order not found")
		}

		if topUp.PaymentProvider != PaymentProviderWaffo {
			return ErrPaymentMethodMismatch
		}

		if topUp.Status == common.TopUpStatusSuccess {
			return nil // 幂等：已成功直接返回
		}

		if topUp.Status != common.TopUpStatusPending {
			return errors.New("invalid top-up order status")
		}

		unit := walletQuotaUnit()
		quotaToAdd, err = topUp.creditedQuota(unit)
		if err != nil {
			return err
		}

		return creditOnlineTopUp(tx, topUp, quotaToAdd, unit, nil)
	})

	if err != nil {
		common.SysError(common.LogText("waffo topup failed: %s", err.Error()))
		return errors.New("top-up failed")
	}
	syncCreditUserQuotaCache(topUp.UserId, quotaToAdd, common.LogText("waffo topup"))

	if quotaToAdd > 0 {
		RecordTopupLog(topUp.UserId, common.NewMessage("{{provider}} top-up succeeded, amount added: {{quota}}, payment amount: {{amount}}", map[string]any{"provider": "Waffo", "quota": logger.FormatQuota(quotaToAdd), "amount": fmt.Sprintf("%.2f", topUp.Money)}), callerIp, topUp.PaymentMethod, PaymentMethodWaffo)
	}

	return nil
}

func RechargeWaffoPancake(tradeNo string) (err error) {
	if tradeNo == "" {
		return errors.New("payment order number not provided")
	}

	var quotaToAdd int
	topUp := &TopUp{}

	refCol := "`trade_no`"
	if common.UsingMainDatabase(common.DatabaseTypePostgreSQL) {
		refCol = `"trade_no"`
	}

	err = DB.Transaction(func(tx *gorm.DB) error {
		err := lockForUpdate(tx).Where(refCol+" = ?", tradeNo).First(topUp).Error
		if err != nil {
			return errors.New("top-up order not found")
		}

		if topUp.PaymentProvider != PaymentProviderWaffoPancake {
			return ErrPaymentMethodMismatch
		}

		if topUp.Status == common.TopUpStatusSuccess {
			return nil
		}

		if topUp.Status != common.TopUpStatusPending {
			return errors.New("invalid top-up order status")
		}

		unit := walletQuotaUnit()
		quotaToAdd, err = topUp.creditedQuota(unit)
		if err != nil {
			return err
		}

		return creditOnlineTopUp(tx, topUp, quotaToAdd, unit, nil)
	})

	if err != nil {
		common.SysError(common.LogText("waffo pancake topup failed: %s", err.Error()))
		return errors.New("top-up failed")
	}
	syncCreditUserQuotaCache(topUp.UserId, quotaToAdd, common.LogText("waffo pancake topup"))

	if quotaToAdd > 0 {
		RecordLog(topUp.UserId, LogTypeTopup, common.NewMessage("{{provider}} top-up succeeded, amount added: {{quota}}, payment amount: {{amount}}", map[string]any{"provider": "Waffo Pancake", "quota": logger.FormatQuota(quotaToAdd), "amount": fmt.Sprintf("%.2f", topUp.Money)}))
	}

	return nil
}
