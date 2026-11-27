package model

import (
	"errors"
	"net/http"
	"slices"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

var (
	ErrOrderRateLimitExceeded        = common.NewMessage("Order limit exceeded.")
	ErrOrderRateLimitAccountDisabled = common.NewMessage("Order limit exceeded. Your account has been disabled.")
)

// PaymentOrderWindow stores Unix milliseconds for the most recent accepted
// creations while the rule was enabled. At most 1000 timestamps from the
// last 24 hours suffice for every configurable window and limit.
type PaymentOrderWindow struct {
	UserID       int    `gorm:"primaryKey;autoIncrement:false"`
	CreatedTimes string `gorm:"type:text;not null"`
}

// Acquire the window before the user row in both checkout and manual enable.
// The upsert also takes SQLite's writer lock before reading either row.
func lockPaymentOrderWindow(tx *gorm.DB, userID int) (*PaymentOrderWindow, error) {
	window := PaymentOrderWindow{UserID: userID, CreatedTimes: "[]"}
	if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&window).Error; err != nil {
		return nil, err
	}
	if err := lockForUpdate(tx).First(&window, "user_id = ?", userID).Error; err != nil {
		return nil, err
	}
	return &window, nil
}

func createPaymentOrder(userID int, create func(*gorm.DB) error) error {
	config := operation_setting.GetOrderLimit()
	if !config.Enabled {
		return DB.Transaction(create)
	}
	var user User
	var rejected error
	err := DB.Transaction(func(tx *gorm.DB) error {
		window, err := lockPaymentOrderWindow(tx, userID)
		if err != nil {
			return err
		}
		if err = lockForUpdate(tx).Select("id", "status", "role", "auth_version", "username").First(&user, "id = ?", userID).Error; err != nil {
			return err
		}
		if user.Status != common.UserStatusEnabled {
			return common.NewMessage("User has been banned")
		}

		// A shared clock sampled after the lock avoids per-node clock skew
		// and timestamps from before a request waited for another checkout.
		var now int64
		var clockSQL string
		switch {
		case common.UsingMainDatabase(common.DatabaseTypeSQLite):
			clockSQL = "SELECT CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)"
		case common.UsingMainDatabase(common.DatabaseTypePostgreSQL):
			clockSQL = "SELECT CAST(FLOOR(EXTRACT(EPOCH FROM clock_timestamp()) * 1000) AS BIGINT)"
		default:
			clockSQL = "SELECT CAST(UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3)) * 1000 AS SIGNED)"
		}
		if err = tx.Raw(clockSQL).Scan(&now).Error; err != nil {
			return err
		}
		var times []int64
		if err = common.UnmarshalJsonStr(window.CreatedTimes, &times); err != nil {
			return err
		}
		horizon := now - int64(operation_setting.MaxOrderWindowMinutes)*time.Minute.Milliseconds()
		times = slices.DeleteFunc(times, func(stamp int64) bool { return stamp <= horizon })
		cutoff := now - int64(config.WindowMinutes)*time.Minute.Milliseconds()
		count := 0
		for _, stamp := range times {
			if stamp > cutoff {
				count++
			}
		}
		if count < config.MaxOrders {
			if err = create(tx); err != nil {
				return err
			}
			times = append(times, now)
			if len(times) > operation_setting.MaxOrdersInWindow {
				times = times[len(times)-operation_setting.MaxOrdersInWindow:]
			}
			encoded, err := common.Marshal(times)
			if err != nil {
				return err
			}
			return tx.Model(window).UpdateColumn("created_times", string(encoded)).Error
		}

		// Run the same validations and constraints as an allowed purchase.
		// Roll back all order/subscription/balance changes, keeping our locks
		// so only the account disable is committed on a valid excess request.
		const savepoint = "candidate_order"
		if err = tx.SavePoint(savepoint).Error; err != nil {
			return err
		}
		if err = create(tx); err != nil {
			return err
		}
		if err = tx.RollbackTo(savepoint).Error; err != nil {
			return err
		}
		if user.Role == common.RoleRootUser {
			rejected = ErrOrderRateLimitExceeded
			return nil
		}
		if user.AuthVersion, err = IncrementUserAuthVersionWithTx(tx, userID); err != nil {
			return err
		}
		result := tx.Model(&User{}).Where("id = ? AND status = ? AND role <> ?", userID, common.UserStatusEnabled, common.RoleRootUser).UpdateColumn("status", common.UserStatusDisabled)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return ErrUserAuthVersionConflict
		}
		rejected = ErrOrderRateLimitAccountDisabled
		return nil
	})
	if err != nil {
		return err
	}
	if rejected == ErrOrderRateLimitAccountDisabled {
		RecordAuditLog(nil, AuditLog{
			UserId: userID, Username: user.Username, ActorRole: user.Role,
			Category: AuditCategorySecurity, Action: "user.order_limit_disable",
			Content: "Account disabled for exceeding the order limit", AuthMethod: "system",
			Status: http.StatusOK, Success: true,
			Other: AuditOther{Op: &AuditOperation{
				Action: "user.order_limit_disable",
				Params: AuditFields{"user_id": userID, "window_minutes": config.WindowMinutes, "max_orders": config.MaxOrders},
			}},
		})
		if err := refreshOrderLimitAuth(userID, user.AuthVersion, "order_limit_exceeded"); err != nil {
			common.SysError(common.LogText("failed to refresh authorization after an order-limit disable for user %d: %s", userID, err.Error()))
		}
	}
	return rejected
}

// EnableManagedUser runs after authorization and step-up verification. An
// enable of an already active account must not reset its purchase window.
func EnableManagedUser(user *User, actorRole int) error {
	expectedVersion := user.AuthVersion
	changed := false
	err := DB.Transaction(func(tx *gorm.DB) error {
		_, err := lockPaymentOrderWindow(tx, user.Id)
		if err != nil {
			return err
		}
		var current User
		if err = lockForUpdate(tx).First(&current, user.Id).Error; err != nil {
			return err
		}
		if actorRole < common.RoleAdminUser || (actorRole != common.RoleRootUser && current.Role >= actorRole) {
			return common.NewMessage("No permission to update users of same or higher permission level")
		}
		if current.AuthVersion != expectedVersion {
			return ErrUserAuthVersionConflict
		}
		if current.Status == common.UserStatusEnabled {
			*user = current
			return nil
		}
		if current.AuthVersion, err = IncrementUserAuthVersionWithTx(tx, user.Id); err != nil {
			return err
		}
		if err = tx.Model(&current).UpdateColumn("status", common.UserStatusEnabled).Error; err != nil {
			return err
		}
		if err = tx.Where("user_id = ?", user.Id).Delete(&PaymentOrderWindow{}).Error; err != nil {
			return err
		}
		current.Status = common.UserStatusEnabled
		*user = current
		changed = true
		return nil
	})
	if err != nil || !changed {
		return err
	}
	return refreshOrderLimitAuth(user.Id, user.AuthVersion, "admin_enable")
}

func refreshOrderLimitAuth(userID int, authVersion int64, reason string) error {
	cacheErr := PublishUserAuthCache(userID)
	tokenErr := InvalidateUserTokensCache(userID)
	_, sessionErr := revokeUserSessions(userID, "", reason, authVersion)
	return errors.Join(cacheErr, tokenErr, sessionErr)
}
