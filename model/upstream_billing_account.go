package model

import (
	"crypto/sha256"
	"fmt"
	"slices"

	"github.com/QuantumNous/new-api/common"
	"gorm.io/gorm"
)

type UpstreamBillingAccount struct {
	Id             string  `json:"id" gorm:"type:varchar(36);primaryKey"`
	Name           string  `json:"name" gorm:"type:varchar(128);not null"`
	Kind           string  `json:"kind" gorm:"type:varchar(16);not null"`
	PanelURL       string  `json:"panel_url" gorm:"type:text;not null"`
	UsdRate        float64 `json:"usd_rate" gorm:"not null"`
	Credential     string  `json:"-" gorm:"type:text;not null"`
	UpstreamUserId int     `json:"-" gorm:"not null"`
	// Identity is the unique provider, canonical panel and verified upstream user.
	Identity   string `json:"-" gorm:"type:varchar(64);not null;uniqueIndex"`
	Version    int64  `json:"version" gorm:"not null"`
	ChannelIds []int  `json:"channel_ids" gorm:"-"`
}

type UpstreamBillingAccountChannel struct {
	AccountId string                  `gorm:"type:varchar(36);primaryKey"`
	ChannelId int                     `gorm:"primaryKey;autoIncrement:false;index"`
	Account   *UpstreamBillingAccount `gorm:"foreignKey:AccountId;constraint:OnDelete:CASCADE"`
	Channel   *Channel                `gorm:"foreignKey:ChannelId;constraint:OnDelete:CASCADE"`
}

var (
	ErrBillingAccountChanged        = common.NewMessage("The billing account or its channels changed. Reload and try again.")
	ErrBillingIdentityInUse         = common.NewMessage("Another billing account already uses this upstream login.")
	ErrBillingAccountManagesChannel = common.NewMessage("Manage this channel through its shared billing account.")
)

// Read accounts and their assignments in one statement so credentials cannot
// be combined with memberships from a different configuration revision.
func GetUpstreamBillingAccounts() ([]UpstreamBillingAccount, error) {
	var rows []struct {
		UpstreamBillingAccount `gorm:"embedded"`
		BoundChannelID         *int
	}
	err := DB.Table("upstream_billing_accounts AS a").Select("a.*, b.channel_id AS bound_channel_id").
		Joins("LEFT JOIN upstream_billing_account_channels AS b ON b.account_id = a.id").
		Order("a.name, a.id, b.channel_id").Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	out := make([]UpstreamBillingAccount, 0)
	for _, row := range rows {
		if len(out) == 0 || out[len(out)-1].Id != row.Id {
			row.ChannelIds = []int{}
			out = append(out, row.UpstreamBillingAccount)
		}
		if row.BoundChannelID != nil {
			a := &out[len(out)-1]
			a.ChannelIds = append(a.ChannelIds, *row.BoundChannelID)
		}
	}
	return out, nil
}

func ChannelHasSharedBillingAccount(channelID int) (bool, error) {
	var n int64
	err := DB.Model(&UpstreamBillingAccountChannel{}).Where("channel_id = ?", channelID).Count(&n).Error
	return n > 0, err
}

// lockLegacyBillingChannel serializes legacy writes with shared account assignments.
func lockLegacyBillingChannel(tx *gorm.DB, id int) error {
	var ch Channel
	if err := lockForUpdate(tx).Select("id").First(&ch, "id = ?", id).Error; err != nil {
		return err
	}
	var rows []UpstreamBillingAccountChannel
	if err := lockForUpdate(tx).Where("channel_id = ?", id).Find(&rows).Error; err != nil {
		return err
	}
	if len(rows) > 0 {
		return ErrBillingAccountManagesChannel
	}
	return nil
}

// SaveVerifiedUpstreamBillingAccount commits only the key snapshot verified by
// the upstream. Do not hold database locks during remote authentication.
func SaveVerifiedUpstreamBillingAccount(account *UpstreamBillingAccount, channels []*Channel) error {
	if account.UpstreamUserId <= 0 || account.Credential == "" {
		return ErrBillingAccountChanged
	}
	account.Identity = fmt.Sprintf("%x", sha256.Sum256([]byte(fmt.Sprintf("%s\x00%s\x00%d", account.Kind, account.PanelURL, account.UpstreamUserId))))
	next := *account
	next.Version++
	err := DB.Transaction(func(tx *gorm.DB) error {
		var duplicate int64
		if err := tx.Model(&UpstreamBillingAccount{}).Where("identity = ? AND id <> ?", account.Identity, account.Id).Count(&duplicate).Error; err != nil {
			return err
		}
		if duplicate > 0 {
			return ErrBillingIdentityInUse
		}
		// Grab channel locks in primary-key order before taking any membership
		// locks. Legacy writes use the same lock order.
		for chunk := range slices.Chunk(channels, 200) {
			ids := make([]int, len(chunk))
			for i, ch := range chunk {
				ids[i] = ch.Id
			}
			var current []Channel
			if err := lockForUpdate(tx).Select("id", "key").Where("id IN ?", ids).Order("id").Find(&current).Error; err != nil {
				return err
			}
			if len(current) != len(chunk) {
				return ErrBillingAccountChanged
			}
			for i, ch := range current {
				if ch.Id != chunk[i].Id || ch.Key != chunk[i].Key {
					return ErrBillingAccountChanged
				}
			}

		}
		version := account.Version
		if version == 0 {
			if err := tx.Create(&next).Error; err != nil {
				return err
			}
		} else {
			res := tx.Model(&UpstreamBillingAccount{}).Where("id = ? AND version = ?", account.Id, version).Select("name", "kind", "panel_url", "usd_rate", "credential", "upstream_user_id", "identity", "version").Updates(&next)
			if res.Error != nil {
				return res.Error
			}
			if res.RowsAffected != 1 {
				return ErrBillingAccountChanged
			}
			if err := tx.Where("account_id = ?", account.Id).Delete(&UpstreamBillingAccountChannel{}).Error; err != nil {
				return err
			}
		}
		for chunk := range slices.Chunk(channels, 200) {
			bindings := make([]UpstreamBillingAccountChannel, len(chunk))
			for i, ch := range chunk {
				bindings[i] = UpstreamBillingAccountChannel{ChannelId: ch.Id, AccountId: account.Id}
			}
			if err := tx.Create(&bindings).Error; err != nil {
				return err
			}
		}
		return nil
	})
	if err == nil {
		account.Version = next.Version
	}
	return err
}

func DeleteUpstreamBillingAccount(id string, version int64) error {
	return DB.Transaction(func(tx *gorm.DB) error {
		var a UpstreamBillingAccount
		if err := lockForUpdate(tx).Select("id", "version").First(&a, "id = ?", id).Error; err != nil {
			return err
		}
		if version != 0 && a.Version != version {
			return ErrBillingAccountChanged
		}
		if err := tx.Where("account_id = ?", id).Delete(&UpstreamBillingAccountChannel{}).Error; err != nil {
			return err
		}
		return tx.Delete(&a).Error
	})
}
