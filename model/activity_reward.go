package model

import (
	"errors"
	"strings"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const (
	ActivityRewardWheel    = "wheel"
	ActivityRewardCashback = "cashback"
	ActivityRewardTransfer = "transfer"

	ActivityRewardEarned   = "earned"
	ActivityRewardPending  = "pending"
	ActivityRewardApproved = "approved"
	ActivityRewardReturned = "returned"
	ActivityRewardVoided   = "voided"
)

// Only earnings recorded after this account was introduced enter it. Historical
// wheel draws and claimed cashback were already paid into the user's wallet.
type ActivityRewardAccount struct {
	UserID        int   `json:"-" gorm:"primaryKey;autoIncrement:false"`
	WheelQuota    int   `json:"wheel_quota" gorm:"not null"`
	CashbackQuota int   `json:"cashback_quota" gorm:"not null"`
	PendingQuota  int   `json:"pending_quota" gorm:"not null"`
	Revision      int64 `json:"revision" gorm:"not null"`
}

// An earning references a draw ID or a Beijing day. A transfer references the
// exact revision the user confirmed. Its source amounts never change on review.
type ActivityRewardRecord struct {
	ID            int64  `json:"id" gorm:"primaryKey;index:idx_reward_user_record,priority:2;index:idx_reward_review,priority:3"`
	UserID        int    `json:"user_id" gorm:"not null;uniqueIndex:idx_reward_source,priority:1;index:idx_reward_user_record,priority:1"`
	Kind          string `json:"kind" gorm:"size:16;not null;uniqueIndex:idx_reward_source,priority:2;index:idx_reward_review,priority:1"`
	SourceID      int64  `json:"source_id" gorm:"not null;uniqueIndex:idx_reward_source,priority:3"`
	WheelQuota    int    `json:"wheel_quota" gorm:"not null"`
	CashbackQuota int    `json:"cashback_quota" gorm:"not null"`
	Status        string `json:"status" gorm:"size:16;not null;index:idx_reward_review,priority:2"`
	CreatedAt     int64  `json:"created_at" gorm:"not null"`
	ReviewedAt    int64  `json:"reviewed_at,omitempty" gorm:"not null"`
	ReviewedBy    int    `json:"reviewed_by,omitempty" gorm:"not null"`
	Reason        string `json:"reason,omitempty" gorm:"size:255;not null"`
}

type ActivityRewardReviewItem struct {
	ActivityRewardRecord
	Username    string `json:"username"`
	DisplayName string `json:"display_name"`
}

func GetActivityRewardAccount(userID int) (*ActivityRewardAccount, error) {
	var account ActivityRewardAccount
	err := DB.Where("user_id = ?", userID).Limit(1).Find(&account).Error
	return &account, err
}

// Called inside the source transaction, after locking the enabled user. The
// pending portion counts toward the ceiling so a rejection can always return it.
func earnActivityReward(tx *gorm.DB, userID int, kind string, sourceID int64, amount int) error {
	if amount <= 0 || amount > common.MaxWalletQuota || userID <= 0 || sourceID <= 0 {
		return ErrWalletQuotaLimitExceeded
	}
	record := ActivityRewardRecord{UserID: userID, Kind: kind, SourceID: sourceID, Status: ActivityRewardEarned}
	changes := map[string]any{"revision": gorm.Expr("revision + 1")}
	switch kind {
	case ActivityRewardWheel:
		record.WheelQuota = amount
		changes["wheel_quota"] = gorm.Expr("wheel_quota + ?", amount)
	case ActivityRewardCashback:
		record.CashbackQuota = amount
		changes["cashback_quota"] = gorm.Expr("cashback_quota + ?", amount)
	default:
		return common.NewMessage("Invalid parameters")
	}
	if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&ActivityRewardAccount{UserID: userID}).Error; err != nil {
		return err
	}
	result := tx.Model(&ActivityRewardAccount{}).Where("user_id = ? AND wheel_quota + cashback_quota + pending_quota <= ?", userID, common.MaxWalletQuota-amount).UpdateColumns(changes)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return ErrWalletQuotaLimitExceeded
	}
	return tx.Create(&record).Error
}

func (r ActivityRewardRecord) TotalQuota() (int, error) {
	if r.WheelQuota < 0 || r.CashbackQuota < 0 || r.WheelQuota > common.MaxWalletQuota-r.CashbackQuota {
		return 0, ErrWalletQuotaLimitExceeded
	}
	total := r.WheelQuota + r.CashbackQuota
	if total == 0 {
		return 0, common.NewMessage("No activity credit is available.")
	}
	return total, nil
}

func RequestActivityTransfer(userID int, revision int64) (*ActivityRewardRecord, error) {
	if userID <= 0 || revision <= 0 {
		return nil, common.NewMessage("Invalid parameters")
	}
	request := ActivityRewardRecord{UserID: userID, Kind: ActivityRewardTransfer, SourceID: revision, Status: ActivityRewardPending}
	err := DB.Transaction(func(tx *gorm.DB) error {
		var account ActivityRewardAccount
		if err := lockForUpdate(tx).Where("user_id = ?", userID).Take(&account).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return common.NewMessage("No activity credit is available.")
			}
			return err
		}
		if account.PendingQuota != 0 {
			return common.NewMessage("An activity transfer is already pending.")
		}
		if account.Revision != revision {
			return common.NewMessage("Your activity credit changed. Refresh and try again.")
		}
		request.WheelQuota, request.CashbackQuota = account.WheelQuota, account.CashbackQuota
		amount, err := request.TotalQuota()
		if err != nil {
			return err
		}
		result := tx.Model(&ActivityRewardAccount{}).Where("user_id = ? AND revision = ? AND pending_quota = 0", userID, revision).
			UpdateColumns(map[string]any{"wheel_quota": 0, "cashback_quota": 0, "pending_quota": amount, "revision": gorm.Expr("revision + 1")})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return common.NewMessage("Your activity credit changed. Refresh and try again.")
		}
		return tx.Create(&request).Error
	})
	if err != nil {
		return nil, err
	}
	return &request, nil
}

// Transition the pending row once. A failure anywhere (including a full or
// disabled wallet) leaves the request pending with its original frozen amount.
func ReviewActivityTransfer(id int64, reviewerID int, decision, reason string) (*ActivityRewardRecord, error) {
	reason = strings.TrimSpace(reason)
	if id <= 0 || reviewerID <= 0 || utf8.RuneCountInString(reason) > 255 {
		return nil, common.NewMessage("Invalid parameters")
	}
	switch decision {
	case ActivityRewardApproved:
		reason = ""
	case ActivityRewardReturned:
	case ActivityRewardVoided:
		if reason == "" {
			return nil, common.NewMessage("A reason is required to void activity credit.")
		}
	default:
		return nil, common.NewMessage("Invalid parameters")
	}
	var request ActivityRewardRecord
	err := DB.Transaction(func(tx *gorm.DB) error {
		result := tx.Model(&ActivityRewardRecord{}).Where("id = ? AND kind = ? AND status = ?", id, ActivityRewardTransfer, ActivityRewardPending).
			UpdateColumns(map[string]any{"status": decision, "reviewed_at": common.GetTimestamp(), "reviewed_by": reviewerID, "reason": reason})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return common.NewMessage("This activity transfer is no longer pending.")
		}
		if err := tx.First(&request, id).Error; err != nil {
			return err
		}
		amount, err := request.TotalQuota()
		if err != nil {
			return err
		}
		changes := map[string]any{"pending_quota": 0, "revision": gorm.Expr("revision + 1")}
		switch decision {
		case ActivityRewardApproved:
			if err := lockForUpdate(tx).Select("id").Where("id = ? AND status = ?", request.UserID, common.UserStatusEnabled).First(&User{}).Error; err != nil {
				if errors.Is(err, gorm.ErrRecordNotFound) {
					return common.NewMessage("User does not exist or is disabled.")
				}
				return err
			}
			if err := applyWalletDelta(tx, request.UserID, amount); err != nil {
				return err
			}
		case ActivityRewardReturned:
			changes["wheel_quota"] = gorm.Expr("wheel_quota + ?", request.WheelQuota)
			changes["cashback_quota"] = gorm.Expr("cashback_quota + ?", request.CashbackQuota)
		}
		result = tx.Model(&ActivityRewardAccount{}).Where("user_id = ? AND pending_quota = ? AND wheel_quota + cashback_quota <= ?", request.UserID, amount, common.MaxWalletQuota-amount).UpdateColumns(changes)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return common.NewMessage("Activity credit does not match the pending request.")
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	if decision == ActivityRewardApproved {
		invalidateWalletSnapshot(request.UserID)
		rearmWalletQuotaReminderIfRecovered(request.UserID)
	}
	return &request, nil
}

func ListUserActivityRewards(userID int, page *common.PageInfo) ([]ActivityRewardRecord, int64, error) {
	query := DB.Model(&ActivityRewardRecord{}).Where("user_id = ?", userID)
	var total int64
	if err := query.Count(&total).Error; err != nil {
		return nil, 0, err
	}
	rows := []ActivityRewardRecord{}
	err := query.Omit("reviewed_by").Order("id DESC").Limit(page.GetPageSize()).Offset(page.GetStartIdx()).Find(&rows).Error
	return rows, total, err
}

func ListActivityTransfers(status string, page *common.PageInfo) ([]ActivityRewardReviewItem, int64, error) {
	query := DB.Table("activity_reward_records").Where("activity_reward_records.kind = ?", ActivityRewardTransfer)
	switch status {
	case "":
	case ActivityRewardPending, ActivityRewardApproved, ActivityRewardReturned, ActivityRewardVoided:
		query = query.Where("activity_reward_records.status = ?", status)
	default:
		return nil, 0, common.NewMessage("Invalid parameters")
	}
	var total int64
	if err := query.Count(&total).Error; err != nil {
		return nil, 0, err
	}
	rows := []ActivityRewardReviewItem{}
	err := query.Select("activity_reward_records.*, users.username, users.display_name").
		Joins("LEFT JOIN users ON users.id = activity_reward_records.user_id").
		Order("activity_reward_records.id DESC").Limit(page.GetPageSize()).Offset(page.GetStartIdx()).Scan(&rows).Error
	return rows, total, err
}
