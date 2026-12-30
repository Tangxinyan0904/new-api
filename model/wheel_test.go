package model

import (
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/glebarez/sqlite"
	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/mysql"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

func TestCashbackSettingsRejectInvalidRatesLimitsAndWindows(t *testing.T) {
	for _, config := range []string{
		"null", "{}", `{"enabled":true,"rate_percent":0}`,
		`{"enabled":true,"rate_percent":100.01}`, `{"enabled":true,"rate_percent":5.001}`,
		`{"enabled":true,"rate_percent":1,"daily_cap_quota":-1}`,
		`{"enabled":true,"rate_percent":1,"starts_at":100,"ends_at":99}`,
	} {
		_, err := operation_setting.ParseUsageCashbackConfig(config)
		assert.Error(t, err, config)
	}
}

func TestWheelTransactionsDatabaseMatrix(t *testing.T) {
	for _, dialect := range []string{"sqlite", "mysql", "postgres"} {
		t.Run(dialect, func(t *testing.T) {
			var driver gorm.Dialector
			switch dialect {
			case "sqlite":
				driver = sqlite.Open(filepath.Join(t.TempDir(), "wheel.db") + "?_pragma=busy_timeout(10000)")
			case "mysql":
				dsn := os.Getenv("WHEEL_TEST_MYSQL_DSN")
				if dsn == "" {
					t.Skip("set WHEEL_TEST_MYSQL_DSN to a disposable database")
				}
				driver = mysql.Open(dsn)
			case "postgres":
				dsn := os.Getenv("WHEEL_TEST_POSTGRES_DSN")
				if dsn == "" {
					t.Skip("set WHEEL_TEST_POSTGRES_DSN to a disposable database")
				}
				driver = postgres.Open(dsn)
			}
			db, err := gorm.Open(driver, &gorm.Config{})
			require.NoError(t, err)
			sqlDB, err := db.DB()
			require.NoError(t, err)
			prevDB, prevLog, prevMainType, prevLogType := DB, LOG_DB, common.MainDatabaseType(), common.LogDatabaseType()
			prevUnit, prevRedis := common.QuotaPerUnit, common.RedisEnabled
			oldConfig, err := common.Marshal(operation_setting.GetWheelConfig())
			require.NoError(t, err)
			t.Cleanup(func() {
				DB, LOG_DB = prevDB, prevLog
				common.SetDatabaseTypes(prevMainType, prevLogType)
				initCol()
				common.QuotaPerUnit, common.RedisEnabled = prevUnit, prevRedis
				assert.NoError(t, operation_setting.LoadWheelConfig(string(oldConfig)))
				assert.NoError(t, sqlDB.Close())
			})
			DB, LOG_DB = db, db
			common.SetDatabaseTypes(common.DatabaseType(dialect), common.DatabaseType(dialect))
			initCol()
			common.QuotaPerUnit, common.RedisEnabled = 100, false
			require.NoError(t, db.AutoMigrate(&User{}, &TopUp{}, &Log{}, &WheelAccount{}, &WheelDraw{}, &WheelGrant{}, &InvoiceAdjustment{}))
			require.NoError(t, db.AutoMigrate(&ActivityRewardAccount{}, &ActivityRewardRecord{}))
			// Each matrix database is disposable; use unique users and orders so
			// the same suite can run again against it.
			member := User{Username: uuid.NewString()[:16], AffCode: uuid.NewString()[:8], Status: common.UserStatusEnabled, Role: common.RoleCommonUser}
			staff := User{Username: uuid.NewString()[:16], AffCode: uuid.NewString()[:8], Status: common.UserStatusEnabled, Role: common.RoleAdminUser}
			require.NoError(t, db.Create(&member).Error)
			require.NoError(t, db.Create(&staff).Error)
			const active = `{"enabled":true,"prizes":[{"amount_usd":1.25,"weight":1}]}`
			const inactive = `{"enabled":false,"prizes":[{"amount_usd":0,"weight":1}]}`
			require.NoError(t, operation_setting.LoadWheelConfig(active))
			first := TopUp{UserId: member.Id, Amount: 45, Money: 3, TradeNo: uuid.NewString(), PaymentProvider: PaymentProviderEpay, Status: common.TopUpStatusPending}
			require.NoError(t, first.Insert())
			replayed, err := RechargeEpay(first.TradeNo, "alipay", "")
			require.NoError(t, err)
			assert.False(t, replayed)
			replayed, err = RechargeEpay(first.TradeNo, "alipay", "")
			require.NoError(t, err)
			assert.True(t, replayed)
			require.NoError(t, db.First(&first, first.Id).Error)
			assert.Equal(t, 4500, first.CreditedQuota)
			account, err := GetWheelAccount(member.Id)
			require.NoError(t, err)
			assert.EqualValues(t, 0, account.Spins)
			assert.EqualValues(t, 45, account.ProgressUSD)
			require.NoError(t, operation_setting.LoadWheelConfig(inactive))
			paused := TopUp{UserId: member.Id, Amount: 10, Money: 10, TradeNo: uuid.NewString(), PaymentProvider: PaymentProviderWaffo, Status: common.TopUpStatusPending}
			require.NoError(t, paused.Insert())
			require.NoError(t, RechargeWaffo(paused.TradeNo, ""))
			require.NoError(t, operation_setting.LoadWheelConfig(active))
			stripe := TopUp{UserId: member.Id, Amount: 100, Money: 6, TradeNo: uuid.NewString(), PaymentProvider: PaymentProviderStripe, Status: common.TopUpStatusPending}
			require.NoError(t, stripe.Insert())
			require.NoError(t, Recharge(stripe.TradeNo, "customer", ""))
			account, err = GetWheelAccount(member.Id)
			require.NoError(t, err)
			assert.EqualValues(t, 1, account.Spins)
			assert.EqualValues(t, 1, account.ProgressUSD)

			applied, err := GrantWheelSpins(staff.Id, staff.Id, 1, uuid.NewString())
			require.Error(t, err)
			assert.False(t, applied)
			grantKey := uuid.NewString()
			applied, err = GrantWheelSpins(member.Id, staff.Id, 9, grantKey)
			require.NoError(t, err)
			assert.True(t, applied)
			applied, err = GrantWheelSpins(member.Id, staff.Id, 9, grantKey)
			require.NoError(t, err)
			assert.False(t, applied)
			applied, err = GrantWheelSpins(member.Id, staff.Id, 8, grantKey)
			require.Error(t, err)
			assert.False(t, applied)
			drawKey := uuid.NewString()
			var draws [2]*WheelDraw
			var errs [2]error
			start := make(chan struct{})
			var wg sync.WaitGroup
			for i := range draws {
				wg.Go(func() { <-start; draws[i], _, errs[i] = DrawWheel(member.Id, 10, drawKey) })
			}
			close(start)
			wg.Wait()
			for i := range errs {
				require.NoError(t, errs[i])
			}
			assert.Equal(t, draws[0].ID, draws[1].ID)
			require.Len(t, draws[0].Rewards, 10)
			assert.Equal(t, 12.5, draws[0].TotalUSD)
			assert.Equal(t, 6100, getUserQuotaForPaymentGuardTest(t, member.Id), "an award is not spendable until approved")
			require.NoError(t, operation_setting.LoadWheelConfig(inactive))
			replay, created, err := DrawWheel(member.Id, 10, drawKey)
			assert.False(t, created)
			require.NoError(t, err)
			assert.Equal(t, draws[0], replay)
			_, _, err = DrawWheel(member.Id, 1, drawKey)
			assert.Error(t, err)
			_, _, err = DrawWheel(member.Id, 1, uuid.NewString())
			assert.Error(t, err)
			history, err := ListWheelDraws(member.Id)
			require.NoError(t, err)
			require.Len(t, history, 1)
			account, err = GetWheelAccount(member.Id)
			require.NoError(t, err)
			assert.Zero(t, account.Spins)
			assert.EqualValues(t, 1, account.ProgressUSD)

			require.NoError(t, operation_setting.LoadWheelConfig(active))
			_, err = GrantWheelSpins(member.Id, staff.Id, 1, uuid.NewString())
			require.NoError(t, err)
			common.QuotaPerUnit = common.MaxWalletQuota
			require.NoError(t, operation_setting.LoadWheelConfig(`{"enabled":true,"prizes":[{"amount_usd":1,"weight":1}]}`))
			_, _, err = DrawWheel(member.Id, 1, uuid.NewString())
			require.ErrorIs(t, err, ErrWalletQuotaLimitExceeded)
			counts, err := WheelSpinCounts([]int{member.Id, staff.Id})
			require.NoError(t, err)
			assert.EqualValues(t, 1, counts[member.Id])
			assert.Zero(t, counts[staff.Id])

			// A losing draw consumes spins and never adds a credit log or
			// recharge progress. Two distinct requests cannot spend the same 20.
			common.QuotaPerUnit = 100
			require.NoError(t, operation_setting.LoadWheelConfig(`{"enabled":true,"prizes":[{"amount_usd":0,"weight":1}]}`))
			_, err = GrantWheelSpins(member.Id, staff.Id, 19, uuid.NewString())
			require.NoError(t, err)
			for i := range draws {
				wg.Go(func() { draws[i], _, errs[i] = DrawWheel(member.Id, 20, uuid.NewString()) })
			}
			wg.Wait()
			succeeded := 0
			for i, draw := range draws {
				if draw == nil {
					require.EqualError(t, errs[i], "Not enough spins.")
					continue
				}
				succeeded++
				require.NoError(t, errs[i])
				assert.Equal(t, make([]float64, 20), draw.Rewards)
				assert.Zero(t, draw.TotalQuota)
			}
			assert.Equal(t, 1, succeeded)
			account, err = GetWheelAccount(member.Id)
			require.NoError(t, err)
			assert.Zero(t, account.Spins)
			assert.EqualValues(t, 1, account.ProgressUSD)
			assert.Equal(t, 6100, getUserQuotaForPaymentGuardTest(t, member.Id))
			history, err = ListWheelDraws(member.Id)
			require.NoError(t, err)
			require.Len(t, history, 2)
			assert.Equal(t, 20, history[0].Count)
			assert.Equal(t, 10, history[1].Count)

			// A Creem order already expresses Amount in raw quota; the other
			// two wallet providers and manual Epay completion express it in USD.
			for _, provider := range []string{PaymentProviderCreem, PaymentProviderWaffo, PaymentProviderWaffoPancake, PaymentProviderEpay} {
				order := TopUp{UserId: member.Id, TradeNo: uuid.NewString(), Amount: 50, Money: 3, PaymentProvider: provider, Status: common.TopUpStatusPending}
				if provider == PaymentProviderCreem {
					order.Amount = 5000
				}
				require.NoError(t, order.Insert())
				switch provider {
				case PaymentProviderCreem:
					require.NoError(t, RechargeCreem(order.TradeNo, "", "", ""))
				case PaymentProviderWaffo:
					require.NoError(t, RechargeWaffo(order.TradeNo, ""))
				case PaymentProviderWaffoPancake:
					require.NoError(t, RechargeWaffoPancake(order.TradeNo))
				default:
					require.NoError(t, ManualCompleteTopUp(order.TradeNo, ""))
					require.NoError(t, ManualCompleteTopUp(order.TradeNo, ""))
				}
			}
			account, err = GetWheelAccount(member.Id)
			require.NoError(t, err)
			assert.EqualValues(t, 4, account.Spins)
			assert.EqualValues(t, 1, account.ProgressUSD)
			_, err = AdjustUserQuota(member.Id, staff.Id, staff.Role, "override", 5000)
			require.NoError(t, err)
			unchanged, err := GetWheelAccount(member.Id)
			require.NoError(t, err)
			assert.Equal(t, account, unchanged)

			// Use a second wallet to track the USD value of credits across changes
			// to the quota unit, including amounts that recur in decimal.
			credit := func(amount int64) {
				t.Helper()
				order := TopUp{UserId: staff.Id, TradeNo: uuid.NewString(), Amount: amount, PaymentProvider: PaymentProviderCreem, Status: common.TopUpStatusPending}
				require.NoError(t, order.Insert())
				require.NoError(t, RechargeCreem(order.TradeNo, "", "", ""))
			}
			credit(4500) // $45 at 100 quota/USD
			common.QuotaPerUnit = 200
			oldProgress, err := GetWheelAccount(staff.Id)
			require.NoError(t, err)
			assert.Equal(t, 45.0, oldProgress.ProgressUSD)
			credit(1000) // $5 at the new rate completes the original $50.
			common.QuotaPerUnit = 3
			credit(148) // $49 + 1/3
			credit(1)
			credit(1)
			common.QuotaPerUnit = 100.123
			// A $50 face value credits 5,006 whole quota, slightly less
			// than $50. The wheel follows the wallet's actual credit.
			rounded := TopUp{UserId: staff.Id, TradeNo: uuid.NewString(), Amount: 50, PaymentProvider: PaymentProviderEpay, Status: common.TopUpStatusPending}
			require.NoError(t, rounded.Insert())
			beforeRounded := getUserQuotaForPaymentGuardTest(t, staff.Id)
			_, err = RechargeEpay(rounded.TradeNo, "alipay", "")
			require.NoError(t, err)
			assert.Equal(t, beforeRounded+5006, getUserQuotaForPaymentGuardTest(t, staff.Id))
			fraction, err := GetWheelAccount(staff.Id)
			require.NoError(t, err)
			assert.EqualValues(t, 2, fraction.Spins)
			assert.Equal(t, 5006000.0/100123, fraction.ProgressUSD)
			credit(95117) // Exactly $1000 together with the preceding 5,006 quota.
			finished, err := GetWheelAccount(staff.Id)
			require.NoError(t, err)
			assert.EqualValues(t, 22, finished.Spins)
			assert.Zero(t, finished.ProgressUSD)

			common.QuotaPerUnit = 1e-20
			overflow := TopUp{UserId: staff.Id, TradeNo: uuid.NewString(), Amount: 1, PaymentProvider: PaymentProviderCreem, Status: common.TopUpStatusPending}
			require.NoError(t, overflow.Insert())
			require.Error(t, RechargeCreem(overflow.TradeNo, "", "", ""))
			assert.Equal(t, common.TopUpStatusPending, getTopUpStatusForPaymentGuardTest(t, overflow.TradeNo))
			afterOverflow, err := GetWheelAccount(staff.Id)
			require.NoError(t, err)
			assert.Equal(t, finished, afterOverflow)
			common.QuotaPerUnit = 100

			// Non-integer purchases leave the legacy integer amount empty.
			// Spins still follow the wallet credit, including across callbacks.
			fractional := TopUp{UserId: member.Id, TradeNo: uuid.NewString(), CreditQuota: new(4950), FractionalUnits: new(49.5), Money: 10, PaymentProvider: PaymentProviderEpay, Status: common.TopUpStatusPending}
			require.NoError(t, fractional.Insert())
			for range 2 {
				_, err = RechargeEpay(fractional.TradeNo, "alipay", "")
				require.NoError(t, err)
			}
			progress, err := GetWheelAccount(member.Id)
			require.NoError(t, err)
			assert.EqualValues(t, 5, progress.Spins)
			assert.EqualValues(t, 0.5, progress.ProgressUSD)

			// A failed wallet credit rolls back both the order completion and
			// the preceding wheel-account insert and progress update.
			orphan := TopUp{UserId: member.Id + 1000000, TradeNo: uuid.NewString(), Amount: 50, PaymentProvider: PaymentProviderEpay, Status: common.TopUpStatusPending}
			require.NoError(t, orphan.Insert())
			_, err = RechargeEpay(orphan.TradeNo, "alipay", "")
			require.Error(t, err)
			require.Equal(t, common.TopUpStatusPending, getTopUpStatusForPaymentGuardTest(t, orphan.TradeNo))
			var wheelRows int64
			require.NoError(t, db.Model(&WheelAccount{}).Where("user_id = ?", orphan.UserId).Count(&wheelRows).Error)
			assert.Zero(t, wheelRows)

			t.Run("activity windows and daily wallet claims", func(t *testing.T) {
				require.NoError(t, db.AutoMigrate(&UsageCashbackDay{}))
				original, err := common.Marshal(operation_setting.GetUsageCashbackConfig())
				require.NoError(t, err)
				t.Cleanup(func() { assert.NoError(t, operation_setting.LoadUsageCashbackConfig(string(original))) })
				require.Error(t, operation_setting.ValidateWheelConfig(`{"enabled":true,"starts_at":50,"ends_at":50,"prizes":[{"amount_usd":1,"weight":1}]}`))
				require.NoError(t, operation_setting.LoadWheelConfig(`{"enabled":true,"ends_at":1,"prizes":[{"amount_usd":1,"weight":1}]}`))
				credit(5000)
				_, _, err = DrawWheel(staff.Id, 1, uuid.NewString())
				require.Error(t, err)
				paused, err := GetWheelAccount(staff.Id)
				require.NoError(t, err)
				assert.Equal(t, finished, paused)

				day := time.Date(2026, 12, 10, 16, 0, 0, 0, time.UTC).Unix()
				config := operation_setting.UsageCashbackConfig{Enabled: true, StartsAt: day + 100, EndsAt: day + 500, RatePercent: 5.25, DailyCapQuota: 30}
				data, err := common.Marshal(config)
				require.NoError(t, err)
				require.NoError(t, operation_setting.LoadUsageCashbackConfig(string(data)))
				for _, at := range []int64{day + 99, day + 100} {
					require.NoError(t, recordUsageCashback(member.Id, 400, at))
				}
				config.RatePercent = 10
				config.DailyCapQuota = 0
				data, err = common.Marshal(config)
				require.NoError(t, err)
				require.NoError(t, operation_setting.LoadUsageCashbackConfig(string(data)))
				for _, at := range []int64{day + 499, day + 500} {
					require.NoError(t, recordUsageCashback(member.Id, 400, at))
				}
				// Two concurrent first settlements share one daily balance. The
				// percentage is applied to their sum, prior to rounding.
				settled := make(chan error, 2)
				for _, charge := range []int{199, 201} {
					go func() { settled <- recordUsageCashback(staff.Id, charge, day+499) }()
				}
				for range 2 {
					assert.NoError(t, <-settled)
				}
				other, err := ListUsageCashback(staff.Id)
				require.NoError(t, err)
				require.Len(t, other, 1)
				assert.Equal(t, 400, other[0].UsageQuota)
				assert.Equal(t, 40, other[0].RewardQuota)
				require.NoError(t, operation_setting.LoadUsageCashbackConfig(`{"enabled":false}`))
				require.NoError(t, recordUsageCashback(member.Id, 400, day+200))
				history, err := ListUsageCashback(member.Id)
				require.NoError(t, err)
				require.Len(t, history, 1)
				assert.Equal(t, day, history[0].DayStart)
				assert.Equal(t, 800, history[0].UsageQuota)
				assert.Equal(t, 30, history[0].RewardQuota)
				_, err = claimUsageCashback(member.Id, day, day+86399)
				require.Error(t, err)
				_, err = claimUsageCashback(member.Id, day, day+172800)
				require.Error(t, err)
				before := getUserQuotaForPaymentGuardTest(t, member.Id)
				results := make(chan error, 2)
				for range 2 {
					go func() { _, err := claimUsageCashback(member.Id, day, day+86400); results <- err }()
				}
				wins := 0
				for range 2 {
					if <-results == nil {
						wins++
					}
				}
				require.Equal(t, 1, wins)
				assert.Equal(t, before, getUserQuotaForPaymentGuardTest(t, member.Id))
				earned, err := GetActivityRewardAccount(member.Id)
				require.NoError(t, err)
				assert.Equal(t, 1250, earned.WheelQuota)
				assert.Equal(t, 30, earned.CashbackQuota)
				history, err = ListUsageCashback(member.Id)
				require.NoError(t, err)
				assert.Equal(t, day+86400, history[0].ClaimedAt)
				_, err = claimUsageCashback(member.Id, day, day+86400)
				assert.Error(t, err)
				testActivityRewardTransfers(t, db, member.Id, staff.Id, *earned, before)
			})
		})
	}
}

func testActivityRewardTransfers(t *testing.T, db *gorm.DB, userID, staffID int, earned ActivityRewardAccount, wallet int) {
	t.Helper()
	page := &common.PageInfo{Page: 1, PageSize: 20}
	history, total, err := ListUserActivityRewards(userID, page)
	require.NoError(t, err)
	require.EqualValues(t, 2, total, "only a winning batch and a claimed day earn credit")
	require.Len(t, history, 2)
	assert.Equal(t, ActivityRewardCashback, history[0].Kind)
	assert.Equal(t, ActivityRewardWheel, history[1].Kind)
	_, err = ReviewActivityTransfer(history[0].ID, staffID, ActivityRewardApproved, "")
	require.Error(t, err, "an earning cannot be reviewed as a pending transfer")
	request, err := RequestActivityTransfer(userID, earned.Revision)
	require.NoError(t, err)
	assert.Equal(t, 1250, request.WheelQuota)
	assert.Equal(t, 30, request.CashbackQuota)
	// A rejected request must always fit back into the user's activity
	// account, even if more rewards arrive while the request is pending.
	require.NoError(t, operation_setting.LoadWheelConfig(`{"enabled":true,"prizes":[{"amount_usd":1,"weight":1}]}`))
	common.QuotaPerUnit = common.MaxWalletQuota
	_, _, err = DrawWheel(userID, 1, uuid.NewString())
	common.QuotaPerUnit = 100
	require.ErrorIs(t, err, ErrWalletQuotaLimitExceeded)
	require.NoError(t, operation_setting.LoadWheelConfig(`{"enabled":true,"prizes":[{"amount_usd":1.25,"weight":1}]}`))
	_, _, err = DrawWheel(userID, 1, uuid.NewString())
	require.NoError(t, err)
	held, err := GetActivityRewardAccount(userID)
	require.NoError(t, err)
	assert.Equal(t, 1280, held.PendingQuota)
	assert.Equal(t, 125, held.WheelQuota)
	assert.Zero(t, held.CashbackQuota)
	_, err = RequestActivityTransfer(userID, held.Revision)
	require.Error(t, err, "only one pending application per user")
	_, err = ReviewActivityTransfer(request.ID, staffID, ActivityRewardVoided, "  ")
	require.Error(t, err)
	returned, err := ReviewActivityTransfer(request.ID, staffID, ActivityRewardReturned, "check again")
	require.NoError(t, err)
	assert.Equal(t, ActivityRewardReturned, returned.Status)
	assert.Equal(t, "check again", returned.Reason)
	_, err = ReviewActivityTransfer(request.ID, staffID, ActivityRewardApproved, "")
	require.Error(t, err)
	restored, err := GetActivityRewardAccount(userID)
	require.NoError(t, err)
	assert.Equal(t, 1375, restored.WheelQuota)
	assert.Equal(t, 30, restored.CashbackQuota)
	assert.Zero(t, restored.PendingQuota)
	assert.Equal(t, wallet, getUserQuotaForPaymentGuardTest(t, userID))
	_, err = RequestActivityTransfer(userID, earned.Revision)
	require.Error(t, err, "a stale confirmation cannot include new rewards")

	requests := make(chan *ActivityRewardRecord, 2)
	for range 2 {
		go func() { r, _ := RequestActivityTransfer(userID, restored.Revision); requests <- r }()
	}
	first, second := <-requests, <-requests
	require.NotEqual(t, first == nil, second == nil)
	if first == nil {
		first = second
	}
	require.NoError(t, db.Model(&User{}).Where("id = ?", userID).UpdateColumn("status", common.UserStatusDisabled).Error)
	_, err = ReviewActivityTransfer(first.ID, staffID, ActivityRewardApproved, "")
	require.Error(t, err)
	assert.Equal(t, wallet, getUserQuotaForPaymentGuardTest(t, userID))
	require.NoError(t, db.Model(&User{}).Where("id = ?", userID).UpdateColumn("status", common.UserStatusEnabled).Error)
	require.NoError(t, db.Model(&User{}).Where("id = ?", userID).UpdateColumn("quota", common.MaxWalletQuota).Error)
	_, err = ReviewActivityTransfer(first.ID, staffID, ActivityRewardApproved, "")
	require.ErrorIs(t, err, ErrWalletQuotaLimitExceeded)
	held, err = GetActivityRewardAccount(userID)
	require.NoError(t, err)
	assert.Equal(t, 1405, held.PendingQuota)
	require.NoError(t, db.Model(&User{}).Where("id = ?", userID).UpdateColumn("quota", wallet).Error)
	previousThreshold := common.QuotaRemindThreshold
	common.QuotaRemindThreshold = wallet + 1
	t.Cleanup(func() {
		common.QuotaRemindThreshold = previousThreshold
		assert.NoError(t, ClearWalletQuotaReminder(userID))
	})
	claimed, err := ClaimWalletQuotaReminder(userID, true)
	require.NoError(t, err)
	require.True(t, claimed)
	_, _, err = DrawWheel(userID, 1, uuid.NewString())
	require.NoError(t, err)
	results := make(chan error, 2)
	for range 2 {
		go func() {
			_, err := ReviewActivityTransfer(first.ID, staffID, ActivityRewardApproved, "")
			results <- err
		}()
	}
	require.NotEqual(t, (<-results) == nil, (<-results) == nil)
	assert.Equal(t, wallet+1405, getUserQuotaForPaymentGuardTest(t, userID))
	claimed, err = ClaimWalletQuotaReminder(userID, true)
	require.NoError(t, err)
	assert.True(t, claimed, "activity approval should rearm a low-balance reminder")
	remaining, err := GetActivityRewardAccount(userID)
	require.NoError(t, err)
	assert.Equal(t, 125, remaining.WheelQuota)
	assert.Zero(t, remaining.PendingQuota)
	last, err := RequestActivityTransfer(userID, remaining.Revision)
	require.NoError(t, err)
	voided, err := ReviewActivityTransfer(last.ID, staffID, ActivityRewardVoided, "  duplicate  ")
	require.NoError(t, err)
	assert.Equal(t, "duplicate", voided.Reason)
	assert.Equal(t, staffID, voided.ReviewedBy)
	assert.Positive(t, voided.ReviewedAt)
	remaining, err = GetActivityRewardAccount(userID)
	require.NoError(t, err)
	assert.Zero(t, remaining.WheelQuota+remaining.CashbackQuota+remaining.PendingQuota)
	assert.Equal(t, wallet+1405, getUserQuotaForPaymentGuardTest(t, userID))
	history, total, err = ListUserActivityRewards(userID, page)
	require.NoError(t, err)
	require.EqualValues(t, 7, total)
	assert.Equal(t, ActivityRewardVoided, history[0].Status)
	assert.Zero(t, history[0].ReviewedBy)
	_, total, err = ListUserActivityRewards(staffID, page)
	require.NoError(t, err)
	assert.Zero(t, total, "activity logs are scoped to the authenticated user")
}
