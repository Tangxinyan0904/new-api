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

func TestPaymentOrderLimitDatabaseMatrix(t *testing.T) {
	for _, dialect := range []string{"sqlite", "mysql", "postgres"} {
		t.Run(dialect, func(t *testing.T) {
			var driver gorm.Dialector
			switch dialect {
			case "sqlite":
				driver = sqlite.Open(filepath.Join(t.TempDir(), "orders.db") + "?_pragma=busy_timeout(10000)")
			case "mysql":
				dsn := os.Getenv("ORDER_LIMIT_TEST_MYSQL_DSN")
				if dsn == "" {
					t.Skip("set ORDER_LIMIT_TEST_MYSQL_DSN to a disposable database")
				}
				driver = mysql.Open(dsn)
			case "postgres":
				dsn := os.Getenv("ORDER_LIMIT_TEST_POSTGRES_DSN")
				if dsn == "" {
					t.Skip("set ORDER_LIMIT_TEST_POSTGRES_DSN to a disposable database")
				}
				driver = postgres.Open(dsn)
			}
			db, err := gorm.Open(driver, &gorm.Config{})
			require.NoError(t, err)
			sqlDB, err := db.DB()
			require.NoError(t, err)
			oldDB, oldLog, oldMainType, oldLogType := DB, LOG_DB, common.MainDatabaseType(), common.LogDatabaseType()
			oldRedis, oldMemory := common.RedisEnabled, common.MemoryCacheEnabled
			oldConfig, err := common.Marshal(operation_setting.GetOrderLimit())
			require.NoError(t, err)
			t.Cleanup(func() {
				DB, LOG_DB = oldDB, oldLog
				common.SetDatabaseTypes(oldMainType, oldLogType)
				initCol()
				common.RedisEnabled, common.MemoryCacheEnabled = oldRedis, oldMemory
				assert.NoError(t, operation_setting.LoadOrderLimit(string(oldConfig)))
				assert.NoError(t, sqlDB.Close())
			})
			DB, LOG_DB = db, db
			common.SetDatabaseTypes(common.DatabaseType(dialect), common.DatabaseType(dialect))
			initCol()
			common.RedisEnabled, common.MemoryCacheEnabled = false, false
			require.NoError(t, db.AutoMigrate(&User{}, &Token{}, &TopUp{}, &UserSession{}, &AuditLog{}, &Log{}, &SystemTask{}, &SubscriptionOrder{}, &SubscriptionPlan{}, &UserSubscription{}, &PaymentOrderWindow{}))
			require.NoError(t, operation_setting.LoadOrderLimit(`{"enabled":true,"max_orders":2,"window_minutes":10}`))
			user := User{Username: uuid.NewString()[:16], AffCode: uuid.NewString()[:8], Status: common.UserStatusEnabled, Role: common.RoleCommonUser, Quota: 100}
			require.NoError(t, db.Create(&user).Error)
			stale := user
			session := newTestUserSession(uuid.NewString(), user.Id, common.GetTimestamp())
			require.NoError(t, CreateUserSession(session))
			order := TopUp{UserId: user.Id, Amount: 2, Money: 2, TradeNo: uuid.NewString(), PaymentProvider: PaymentProviderEpay, Status: common.TopUpStatusPending}
			sub := SubscriptionOrder{UserId: user.Id, TradeNo: NewPendingStripeTradeNo(), PaymentProvider: PaymentProviderStripe, Status: common.TopUpStatusPending}
			var errs [2]error
			start := make(chan struct{})
			var wg sync.WaitGroup
			wg.Go(func() { <-start; errs[0] = order.Insert() })
			wg.Go(func() { <-start; errs[1] = sub.Insert() })
			close(start)
			wg.Wait()
			require.NoError(t, errs[0])
			require.NoError(t, errs[1])
			reservation := sub.TradeNo
			bound := "stripe_" + common.GetUUID()
			require.NoError(t, FinalizeStripeCheckout(&sub, reservation, bound))
			require.ErrorIs(t, FinalizeStripeCheckout(&sub, reservation, "stripe_another"), ErrTopUpStatusInvalid)
			require.NoError(t, db.First(&sub, sub.Id).Error)
			assert.Equal(t, bound, sub.TradeNo)
			// A failed duplicate insert must not disable a user at the limit.
			require.Error(t, sub.Insert())
			var stored User
			require.NoError(t, db.First(&stored, user.Id).Error)
			assert.Equal(t, common.UserStatusEnabled, stored.Status)
			plan := SubscriptionPlan{Title: "order window", Enabled: true, PriceAmount: 10, Currency: "USD", DurationUnit: SubscriptionDurationMonth, DurationValue: 1}
			require.NoError(t, db.Create(&plan).Error)
			defer InvalidateSubscriptionPlanCache(plan.Id)
			require.EqualError(t, PurchaseSubscriptionWithBalance(user.Id, plan.Id), "Insufficient balance")
			require.NoError(t, db.Model(&user).UpdateColumn("quota", 20000000).Error)
			require.ErrorIs(t, PurchaseSubscriptionWithBalance(user.Id, plan.Id), ErrOrderRateLimitAccountDisabled)
			require.NoError(t, db.First(&stored, user.Id).Error)
			assert.Equal(t, common.UserStatusDisabled, stored.Status)
			assert.Greater(t, stored.AuthVersion, stale.AuthVersion)
			assert.Equal(t, 20000000, stored.Quota)
			var orders, subscriptions int64
			require.NoError(t, db.Model(&SubscriptionOrder{}).Where("user_id = ?", user.Id).Count(&orders).Error)
			require.NoError(t, db.Model(&UserSubscription{}).Where("user_id = ?", user.Id).Count(&subscriptions).Error)
			assert.EqualValues(t, 1, orders)
			assert.Zero(t, subscriptions)
			var oldSession UserSession
			require.NoError(t, db.First(&oldSession, "sid = ?", session.SID).Error)
			assert.Equal(t, UserSessionStatusRevoked, oldSession.Status)
			var audit AuditLog
			require.NoError(t, db.Where("user_id = ? AND action = ?", user.Id, "user.order_limit_disable").First(&audit).Error)
			stale.DisplayName = "stale"
			require.Error(t, stale.Update(false))
			require.NoError(t, EnableManagedUser(&stored, common.RoleRootUser))
			next := TopUp{UserId: user.Id, Amount: 1, TradeNo: NewPendingStripeTradeNo(), PaymentProvider: PaymentProviderStripe, Status: common.TopUpStatusPending}
			require.NoError(t, next.Insert())
			pending := next.TradeNo
			require.NoError(t, FinalizeStripeCheckout(&next, pending, ""))
			require.ErrorIs(t, FinalizeStripeCheckout(&next, pending, "stripe_late"), ErrTopUpStatusInvalid)
			require.NoError(t, db.First(&next, next.Id).Error)
			assert.Equal(t, common.TopUpStatusFailed, next.Status)
			// Enabling an already enabled account cannot reset its window.
			require.NoError(t, EnableManagedUser(&stored, common.RoleRootUser))
			require.NoError(t, PurchaseSubscriptionWithBalance(user.Id, plan.Id))
			next = TopUp{UserId: user.Id, Amount: 1, TradeNo: uuid.NewString(), PaymentProvider: PaymentProviderEpay, Status: common.TopUpStatusPending}
			require.ErrorIs(t, next.Insert(), ErrOrderRateLimitAccountDisabled)

			root := User{Username: uuid.NewString()[:16], AffCode: uuid.NewString()[:8], Status: common.UserStatusEnabled, Role: common.RoleRootUser}
			require.NoError(t, db.Create(&root).Error)
			require.NoError(t, operation_setting.LoadOrderLimit(`{"enabled":true,"max_orders":1,"window_minutes":1}`))
			rootOrder := TopUp{UserId: root.Id, TradeNo: uuid.NewString(), Status: common.TopUpStatusPending}
			require.NoError(t, rootOrder.Insert())
			rootOrder.Id = 0
			rootOrder.TradeNo = uuid.NewString()
			require.ErrorIs(t, rootOrder.Insert(), ErrOrderRateLimitExceeded)
			require.NoError(t, db.First(&root, root.Id).Error)
			assert.Equal(t, common.UserStatusEnabled, root.Status)
			olderOrder := time.Now().Add(-2 * time.Minute).UnixMilli()
			require.NoError(t, db.Model(&PaymentOrderWindow{}).Where("user_id = ?", root.Id).Update("created_times", common.GetJsonString([]int64{olderOrder})).Error)
			require.NoError(t, rootOrder.Insert()) // original order is outside the one-minute window.
			require.NoError(t, operation_setting.LoadOrderLimit(`{"enabled":true,"max_orders":2,"window_minutes":5}`))
			rootOrder.Id = 0
			rootOrder.TradeNo = uuid.NewString()
			require.ErrorIs(t, rootOrder.Insert(), ErrOrderRateLimitExceeded)
		})
	}
}
