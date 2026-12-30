package model

import (
	"crypto/rand"
	"errors"
	"math/big"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/google/uuid"
	"github.com/shopspring/decimal"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// A user's wheel balance is independent of generic account and wallet edits.
type WheelAccount struct {
	UserID           int     `gorm:"primaryKey;autoIncrement:false" json:"-"`
	Spins            int64   `gorm:"not null" json:"spins"`
	ProgressFraction string  `gorm:"column:progress_usd;type:text;not null" json:"-"`
	ProgressUSD      float64 `gorm:"-" json:"progress_usd"`
}

type WheelDraw struct {
	ID         int64     `gorm:"primaryKey" json:"id"`
	UserID     int       `gorm:"not null;uniqueIndex:,composite:user_request,priority:1" json:"-"`
	RequestID  string    `gorm:"size:36;not null;uniqueIndex:,composite:user_request,priority:2" json:"request_id"`
	Count      int       `gorm:"not null" json:"count"`
	Rewards    []float64 `gorm:"type:text;serializer:json;not null" json:"rewards"`
	TotalUSD   float64   `gorm:"type:decimal(16,6);not null" json:"total_usd"`
	TotalQuota int       `gorm:"not null" json:"-"`
	CreatedAt  int64     `gorm:"not null" json:"created_at"`
}

// WheelGrant records the operator and makes replay of an administrator's
// request safe, including after other spins have been used or added.
type WheelGrant struct {
	ID        int64  `gorm:"primaryKey"`
	UserID    int    `gorm:"not null;uniqueIndex:,composite:user_request,priority:1"`
	RequestID string `gorm:"size:36;not null;uniqueIndex:,composite:user_request,priority:2"`
	ActorID   int    `gorm:"not null"`
	Amount    int64  `gorm:"not null"`
	CreatedAt int64  `gorm:"not null"`
}

// MySQL TEXT can store 65,535 bytes. Apply the same bound on all three
// databases before parsing a stored fraction or writing a new one.
const maxWheelFractionBytes = 65535

func (a WheelAccount) exactProgressUSD() (*big.Rat, error) {
	progress := new(big.Rat)
	raw := a.ProgressFraction
	if raw == "" {
		return progress, nil
	}
	// Accept only the integer/fraction format written by RatString.
	// In particular, exclude big.Rat's exponent and non-decimal syntaxes.
	if len(raw) <= maxWheelFractionBytes && strings.IndexFunc(raw, func(r rune) bool {
		return (r < '0' || r > '9') && r != '/'
	}) == -1 {
		if _, ok := progress.SetString(raw); ok && progress.RatString() == raw && progress.Cmp(big.NewRat(operation_setting.WheelThresholdUSD, 1)) < 0 {
			return progress, nil
		}
	}
	return nil, common.NewMessage("Invalid wheel quota conversion.")
}

func GetWheelAccount(userID int) (WheelAccount, error) {
	account := WheelAccount{UserID: userID}
	if userID <= 0 {
		return account, common.NewMessage("Invalid user ID")
	}
	// Existing users start at zero. A read does not create an account.
	if err := DB.Where("user_id = ?", userID).Limit(1).Find(&account).Error; err != nil {
		return account, err
	}
	progress, err := account.exactProgressUSD()
	if err != nil {
		return account, err
	}
	account.ProgressUSD, _ = progress.Float64()
	return account, nil
}

func WheelSpinCounts(userIDs []int) (map[int]int64, error) {
	counts := make(map[int]int64, len(userIDs))
	if len(userIDs) == 0 {
		return counts, nil
	}
	var accounts []WheelAccount
	if err := DB.Select("user_id", "spins").Where("user_id IN ?", userIDs).Find(&accounts).Error; err != nil {
		return nil, err
	}
	for _, account := range accounts {
		counts[account.UserID] = account.Spins
	}
	return counts, nil
}

func ListWheelDraws(userID int) ([]WheelDraw, error) {
	var draws []WheelDraw
	err := DB.Where("user_id = ?", userID).Order("id DESC").Limit(20).Find(&draws).Error
	return draws, err
}

// All balance mutations acquire the wheel account before touching the
// user's wallet. The insert also acquires SQLite's writer lock even when
// the account already exists; no two draw requests can spend the same spin.
func lockWheelAccount(tx *gorm.DB, userID int) (*WheelAccount, error) {
	account := WheelAccount{UserID: userID, ProgressFraction: "0"}
	if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&account).Error; err != nil {
		return nil, err
	}
	if err := lockForUpdate(tx).First(&account, "user_id = ?", userID).Error; err != nil {
		return nil, err
	}
	return &account, nil
}

// Only online top-ups with a credited amount earn spins. Subscription
// receipts, redemptions, cashback and wheel prizes do not qualify.
func creditWheelProgress(tx *gorm.DB, order *TopUp, creditedQuota int, unit decimal.Decimal) error {
	config := operation_setting.GetWheelConfig()
	// A fractional purchase has a credit snapshot but no integer Amount.
	if (order.Amount > 0 || order.CreditQuota != nil) && operation_setting.ActivityActive(config.Enabled, config.StartsAt, config.EndsAt, order.CompleteTime) {
		switch order.PaymentProvider {
		case PaymentProviderEpay, PaymentProviderStripe, PaymentProviderCreem, PaymentProviderWaffo, PaymentProviderWaffoPancake:
			if !unit.IsPositive() || creditedQuota <= 0 || creditedQuota > common.MaxWalletQuota {
				return ErrInvalidTopUpQuota
			}
			account, err := lockWheelAccount(tx, order.UserId)
			if err != nil {
				return err
			}
			progress, err := account.exactProgressUSD()
			if err != nil {
				return err
			}
			creditUSD := new(big.Rat).SetInt64(int64(creditedQuota))
			creditUSD.Quo(creditUSD, unit.Rat())
			progress.Add(progress, creditUSD)
			// If total progress is n/d USD, divide n by (50*d). The quotient
			// is whole spins and the remainder divided by d is the exact carry.
			threshold := new(big.Int).Mul(progress.Denom(), big.NewInt(operation_setting.WheelThresholdUSD))
			earned, remainder := new(big.Int), new(big.Int)
			earned.QuoRem(progress.Num(), threshold, remainder)
			if account.Spins < 0 || !earned.IsInt64() || account.Spins > common.MaxWalletQuota-earned.Int64() {
				return common.NewMessage("The spin balance limit would be exceeded.")
			}
			fraction := new(big.Rat).SetFrac(remainder, progress.Denom()).RatString()
			if len(fraction) > maxWheelFractionBytes {
				return common.NewMessage("Invalid wheel quota conversion.")
			}
			if err := tx.Model(account).Updates(map[string]any{
				"spins": account.Spins + earned.Int64(), "progress_usd": fraction,
			}).Error; err != nil {
				return err
			}
		}
	}
	return nil
}

// DrawWheel reports a new draw separately from an idempotent replay so an
// identical client retry never produces a second reward audit entry.
func DrawWheel(userID, count int, requestID string) (*WheelDraw, bool, error) {
	key, err := uuid.Parse(requestID)
	if err != nil || key == uuid.Nil || userID <= 0 || (count != 1 && count != 10 && count != 20) {
		return nil, false, common.NewMessage("Invalid parameters")
	}
	requestID = key.String()
	var draw WheelDraw
	var created bool
	err = DB.Transaction(func(tx *gorm.DB) error {
		account, err := lockWheelAccount(tx, userID)
		if err != nil {
			return err
		}
		result := tx.Where("user_id = ? AND request_id = ?", userID, requestID).Limit(1).Find(&draw)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected > 0 {
			if draw.Count != count {
				return common.NewMessage("This request ID has already been used with different parameters.")
			}
			return nil
		}
		config := operation_setting.GetWheelConfig()
		if !operation_setting.ActivityActive(config.Enabled, config.StartsAt, config.EndsAt, common.GetTimestamp()) {
			return common.NewMessage("The prize wheel is disabled.")
		}
		if account.Spins < int64(count) {
			return common.NewMessage("Not enough spins.")
		}
		// A zero-dollar draw also requires a live user.
		var user User
		if err = lockForUpdate(tx).Select("id").Where("id = ? AND status = ?", userID, common.UserStatusEnabled).First(&user).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return common.NewMessage("User does not exist")
			}
			return err
		}
		rewards, totalUSD, totalQuota, err := drawWheelPrizes(config.Prizes, count)
		if err != nil {
			return err
		}
		result = tx.Model(account).Where("spins >= ?", count).UpdateColumn("spins", gorm.Expr("spins - ?", count))
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return common.NewMessage("Not enough spins.")
		}
		draw = WheelDraw{UserID: userID, RequestID: requestID, Count: count, Rewards: rewards, TotalUSD: totalUSD, TotalQuota: totalQuota}
		if err := tx.Create(&draw).Error; err != nil {
			return err
		}
		created = true
		if totalQuota > 0 {
			return earnActivityReward(tx, userID, ActivityRewardWheel, draw.ID, totalQuota)
		}
		return nil
	})
	if err != nil {
		return nil, false, err
	}
	return &draw, created, nil
}

func drawWheelPrizes(prizes []operation_setting.WheelPrize, count int) ([]float64, float64, int, error) {
	unit := walletQuotaUnit()
	if !unit.IsPositive() {
		return nil, 0, 0, common.NewMessage("Invalid wheel quota conversion.")
	}
	// Settings validated at save time may now use a different quota unit.
	// Check every prize before selecting any, so the odds stay as configured.
	var totalWeight int64
	amounts := make([]decimal.Decimal, len(prizes))
	for i, prize := range prizes {
		amounts[i] = decimal.NewFromFloat(prize.AmountUSD)
		if !amounts[i].Mul(unit).IsInteger() {
			return nil, 0, 0, common.NewMessage("The prize amount must convert to whole quota units and have at most six decimal places.")
		}
		totalWeight += int64(prize.Weight)
	}
	if totalWeight <= 0 {
		return nil, 0, 0, common.NewMessage("Invalid parameters")
	}
	rewards := make([]float64, 0, count)
	total := decimal.Zero
	bound := big.NewInt(totalWeight)
	for range count {
		ticket, err := rand.Int(rand.Reader, bound)
		if err != nil {
			return nil, 0, 0, err
		}
		n := ticket.Int64()
		for i, prize := range prizes {
			n -= int64(prize.Weight)
			if n < 0 {
				rewards = append(rewards, prize.AmountUSD)
				total = total.Add(amounts[i])
				break
			}
		}
	}
	quota, err := common.WalletQuotaFromDecimalStrict(total.Mul(unit))
	if err != nil {
		return nil, 0, 0, ErrWalletQuotaLimitExceeded
	}
	return rewards, total.InexactFloat64(), quota, nil
}

// GrantWheelSpins returns applied only for the transaction that committed
// a new grant. An identical retry must not emit another adjustment audit.
func GrantWheelSpins(userID, actorID int, amount int64, requestID string) (bool, error) {
	key, err := uuid.Parse(requestID)
	if err != nil || key == uuid.Nil || userID <= 0 || actorID <= 0 || amount <= 0 || amount > 1_000_000 {
		return false, common.NewMessage("Invalid parameters")
	}
	requestID = key.String()
	applied := false
	err = DB.Transaction(func(tx *gorm.DB) error {
		account, err := lockWheelAccount(tx, userID)
		if err != nil {
			return err
		}
		var users []User
		if err := lockForUpdate(tx).Select("id", "role", "status").Where("id IN ?", []int{actorID, userID}).Order("id").Find(&users).Error; err != nil {
			return err
		}
		var actor, target User
		for _, u := range users {
			if u.Id == actorID {
				actor = u
			}
			if u.Id == userID {
				target = u
			}
		}
		if target.Id == 0 {
			return common.NewMessage("User does not exist")
		}
		if actor.Status != common.UserStatusEnabled || actor.Role < common.RoleAdminUser || (actor.Role != common.RoleRootUser && actor.Role <= target.Role) {
			return common.NewMessage("Insufficient permission to adjust this user")
		}
		var grant WheelGrant
		result := tx.Where("user_id = ? AND request_id = ?", userID, requestID).Limit(1).Find(&grant)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected > 0 {
			if grant.ActorID != actorID || grant.Amount != amount {
				return common.NewMessage("This request ID has already been used with different parameters.")
			}
			return nil
		}
		result = tx.Model(account).Where("spins >= 0 AND spins <= ?", common.MaxWalletQuota-amount).UpdateColumn("spins", gorm.Expr("spins + ?", amount))
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return common.NewMessage("The spin balance limit would be exceeded.")
		}
		if err := tx.Create(&WheelGrant{UserID: userID, ActorID: actorID, RequestID: requestID, Amount: amount}).Error; err != nil {
			return err
		}
		applied = true
		return nil
	})
	return applied && err == nil, err
}
