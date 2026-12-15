package model

import (
	"errors"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/shopspring/decimal"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// UsageCashbackDay is both a daily settlement counter and the claim receipt.
// The first eligible settlement locks the user's rate and cap for that day.
// A later pause, rate edit or expiry never rewrites an earned reward.
type UsageCashbackDay struct {
	UserID          int   `json:"-" gorm:"primaryKey;autoIncrement:false"`
	DayStart        int64 `json:"day_start" gorm:"primaryKey;autoIncrement:false"`
	UsageQuota      int   `json:"usage_quota" gorm:"not null"`
	RateBasisPoints int   `json:"rate_basis_points" gorm:"not null"`
	DailyCapQuota   int   `json:"daily_cap_quota" gorm:"not null"`
	ClaimedAt       int64 `json:"claimed_at" gorm:"not null"`
	RewardQuota     int   `json:"reward_quota" gorm:"-"`
}

const ActivityDaySeconds int64 = 24 * 60 * 60

// Activity dates use Beijing time, independent of the database and host TZ.
func ActivityDayStart(at int64) int64 {
	const offset = 8 * 60 * 60
	return (at+offset)/ActivityDaySeconds*ActivityDaySeconds - offset
}

// RecordUsageCashback accepts only the final settled wallet cost. Failed
// attempts, holds, and subscriptions never enter the daily counter.
func RecordUsageCashback(userID, settledQuota int) {
	if err := recordUsageCashback(userID, settledQuota, time.Now().Unix()); err != nil {
		common.SysError(common.LogText("failed to record usage cashback for user %d: %s", userID, err.Error()))
	}
}

func recordUsageCashback(userID, settledQuota int, at int64) error {
	config := operation_setting.GetUsageCashbackConfig()
	if settledQuota <= 0 || !operation_setting.ActivityActive(config.Enabled, config.StartsAt, config.EndsAt, at) {
		return nil
	}
	if userID <= 0 || settledQuota > common.MaxWalletQuota {
		return ErrInvalidTopUpQuota
	}
	row := UsageCashbackDay{UserID: userID, DayStart: ActivityDayStart(at), UsageQuota: settledQuota, RateBasisPoints: config.RateBasisPoints, DailyCapQuota: config.DailyCapQuota}
	// One atomic increment, even across application nodes. Keep a claimed
	// receipt immutable and flag an out-of-range sum instead of wrapping it.
	increment := gorm.Expr("CASE WHEN usage_cashback_days.claimed_at > 0 THEN usage_cashback_days.usage_quota WHEN usage_cashback_days.usage_quota > ? THEN ? ELSE usage_cashback_days.usage_quota + ? END",
		common.MaxWalletQuota-settledQuota, common.MaxWalletQuota+1, settledQuota)
	// This upsert has no associations or hooks. Its single statement is
	// atomic without a separate BEGIN and COMMIT on every paid request.
	return DB.Session(&gorm.Session{SkipDefaultTransaction: true}).Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "user_id"}, {Name: "day_start"}},
		DoUpdates: clause.Assignments(map[string]any{"usage_quota": increment}),
	}).Create(&row).Error
}

func (d *UsageCashbackDay) computeReward() error {
	if d.UsageQuota < 0 || d.UsageQuota > common.MaxWalletQuota || d.RateBasisPoints < 0 || d.RateBasisPoints > 10000 || d.DailyCapQuota < 0 || d.DailyCapQuota > common.MaxWalletQuota {
		return ErrWalletQuotaLimitExceeded
	}
	reward := decimal.NewFromInt(int64(d.UsageQuota)).Mul(decimal.NewFromInt(int64(d.RateBasisPoints))).Shift(-4).Floor()
	if d.DailyCapQuota > 0 {
		reward = decimal.Min(reward, decimal.NewFromInt(int64(d.DailyCapQuota)))
	}
	quota, err := common.WalletQuotaFromDecimalStrict(reward)
	if err != nil {
		return err
	}
	d.RewardQuota = quota
	return nil
}

func ListUsageCashback(userID int) ([]UsageCashbackDay, error) {
	rows := []UsageCashbackDay{}
	if err := DB.Where("user_id = ?", userID).Order("day_start DESC").Limit(31).Find(&rows).Error; err != nil {
		return nil, err
	}
	for i := range rows {
		if err := rows[i].computeReward(); err != nil {
			return nil, err
		}
	}
	return rows, nil
}

func ClaimUsageCashback(userID int, dayStart int64) (*UsageCashbackDay, error) {
	return claimUsageCashback(userID, dayStart, common.GetTimestamp())
}

func claimUsageCashback(userID int, dayStart, now int64) (*UsageCashbackDay, error) {
	if userID <= 0 || dayStart != ActivityDayStart(now)-ActivityDaySeconds {
		return nil, common.NewMessage("Only yesterday's cashback can be claimed. Refresh the page and try again.")
	}
	var receipt UsageCashbackDay
	err := DB.Transaction(func(tx *gorm.DB) error {
		// A conditional write acquires the SQLite writer lock too. Only its
		// winner is allowed to credit the balance, in this same transaction.
		result := tx.Model(&UsageCashbackDay{}).Where("user_id = ? AND day_start = ? AND claimed_at = 0", userID, dayStart).UpdateColumn("claimed_at", now)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return common.NewMessage("No unclaimed cashback for yesterday.")
		}
		if err := tx.First(&receipt, "user_id = ? AND day_start = ?", userID, dayStart).Error; err != nil {
			return err
		}
		if err := receipt.computeReward(); err != nil {
			return err
		}
		if receipt.RewardQuota <= 0 {
			return common.NewMessage("No unclaimed cashback for yesterday.")
		}
		if err := lockForUpdate(tx).Select("id").Where("id = ? AND status = ?", userID, common.UserStatusEnabled).First(&User{}).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return common.NewMessage("User does not exist")
			}
			return err
		}
		err := creditTopUpQuota(tx, userID, receipt.RewardQuota, nil)
		if errors.Is(err, ErrTopUpQuotaLimitExceeded) {
			return ErrWalletQuotaLimitExceeded
		}
		return err
	})
	if err != nil {
		return nil, err
	}
	syncCreditUserQuotaCache(userID, receipt.RewardQuota, "usage cashback")
	return &receipt, nil
}
