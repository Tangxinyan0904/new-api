package model

import (
	"errors"
	"sort"
	"strconv"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/shopspring/decimal"
	"gorm.io/gorm"
)

// AffiliateRebateRateChange records when the recharge rebate switch or rate
// changed. A top-up earns the rebate rate that was in effect when it
// completed, so later setting changes never rewrite rebates already earned.
type AffiliateRebateRateChange struct {
	Id              int   `json:"id"`
	EffectiveAt     int64 `json:"effective_at" gorm:"index"`
	EffectiveNanos  int   `json:"-"`
	Enabled         bool  `json:"enabled"`
	RateBasisPoints int   `json:"rate_basis_points"`
	StartsAt        int64 `json:"starts_at"`
	EndsAt          int64 `json:"ends_at"`
	InviteeCapQuota int   `json:"invitee_cap_quota"`
	Period          int   `json:"period"`
	ChangedBy       int   `json:"changed_by"`
}

type affiliateRebateRateTimeline []AffiliateRebateRateChange

func loadAffiliateRebateRateTimeline(tx *gorm.DB) (affiliateRebateRateTimeline, error) {
	changes := make([]AffiliateRebateRateChange, 0)
	if err := tx.Order("effective_at asc, COALESCE(effective_nanos, 0) asc, id asc").Find(&changes).Error; err != nil {
		return nil, err
	}
	return changes, nil
}

// Rules are resolved at the time of completed payment, never at sign-up
// or withdrawal. A later edit cannot retroactively change an expired window.
func (timeline affiliateRebateRateTimeline) ruleAt(at int64, nanos int) AffiliateRebateRateChange {
	index := sort.Search(len(timeline), func(i int) bool {
		rule := timeline[i]
		return rule.EffectiveAt > at || (rule.EffectiveAt == at && rule.EffectiveNanos > nanos)
	})
	if index == 0 {
		return AffiliateRebateRateChange{Enabled: true, RateBasisPoints: operation_setting.LegacyAffiliateRebateBasisPoints}
	}
	return timeline[index-1]
}

type affiliatePeriodKey struct {
	period, friend int
}

// Process payments in completion order so later cap or rate edits only
// affect future payments. Carry fractional units instead of rounding each
// individual top-up, retaining the original aggregation for legacy entries.
type affiliateLedger struct {
	timeline affiliateRebateRateTimeline
	legacy   map[int]int
	earned   map[affiliatePeriodKey]decimal.Decimal
}

func (l *affiliateLedger) accrue(topUp TopUp, credited int) (rebate, bps int, err error) {
	at := topUpRebateTime(topUp)
	rule := l.timeline.ruleAt(at, topUp.CompleteNanos)
	if !operation_setting.ActivityActive(rule.Enabled, rule.StartsAt, rule.EndsAt, at) || rule.RateBasisPoints <= 0 || credited <= 0 {
		return 0, 0, nil
	}
	bps = rule.RateBasisPoints
	// A legacy order has neither a period nor a captured wallet credit.
	// New online credits already belong to period 1 before a cap is set.
	if rule.Period == 0 && topUp.CreditedQuota == 0 {
		if l.legacy == nil {
			l.legacy = make(map[int]int)
		}
		before := l.legacy[bps]
		after, err := addAffiliateQuota(before, credited)
		if err != nil {
			return 0, 0, err
		}
		oldQuota, err := affiliateRebateQuota(before, bps)
		if err != nil {
			return 0, 0, err
		}
		newQuota, err := affiliateRebateQuota(after, bps)
		if err != nil {
			return 0, 0, err
		}
		l.legacy[bps] = after
		return newQuota - oldQuota, bps, nil
	}
	if l.earned == nil {
		l.earned = make(map[affiliatePeriodKey]decimal.Decimal)
	}
	key := affiliatePeriodKey{max(1, rule.Period), topUp.UserId}
	before := l.earned[key]
	after := before.Add(decimal.NewFromInt(int64(credited)).Mul(decimal.NewFromInt(int64(bps))).Shift(-4))
	if rule.InviteeCapQuota > 0 {
		limit := decimal.NewFromInt(int64(rule.InviteeCapQuota))
		if before.GreaterThanOrEqual(limit) {
			return 0, bps, nil
		}
		after = decimal.Min(after, limit)
	}
	l.earned[key] = after
	quota, err := affiliateQuotaFromDecimal(after.Floor().Sub(before.Floor()))
	return quota, bps, err
}

// topUpRebateTime is the moment that decides which rebate rate a top-up earns.
func topUpRebateTime(topUp TopUp) int64 {
	if topUp.CompleteTime > 0 {
		return topUp.CompleteTime
	}
	return topUp.CreateTime
}

func affiliateRebateQuota(creditedQuota int, basisPoints int) (int, error) {
	if basisPoints <= 0 || creditedQuota <= 0 {
		return 0, nil
	}
	return affiliateQuotaFromDecimal(
		decimal.NewFromInt(int64(creditedQuota)).
			Mul(decimal.NewFromInt(int64(basisPoints))).
			Div(decimal.NewFromInt(10000)),
	)
}

// affiliateLocalDayStart returns the start of the deployment's local day.
func affiliateLocalDayStart(now int64) int64 {
	year, month, day := time.Unix(now, 0).In(time.Local).Date()
	return time.Date(year, month, day, 0, 0, 0, 0, time.Local).Unix()
}

// All option updates serialize on the same saved rows in this transaction.
// Checking the previous period also makes a retried "new period" request safe.
func recordAffiliateRebateRateChange(tx *gorm.DB, setting operation_setting.AffiliateSetting, bps, expectedPeriod, changedBy int) error {
	// A locking read observes the latest committed period even under
	// MySQL's repeatable-read isolation, after waiting on the option rows.
	var last AffiliateRebateRateChange
	res := lockForUpdate(tx).Order("id DESC").Limit(1).Find(&last)
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		last = AffiliateRebateRateChange{Enabled: true, RateBasisPoints: operation_setting.LegacyAffiliateRebateBasisPoints}
	}
	if last.Period != expectedPeriod {
		return common.NewMessage("The invitation period has changed. Refresh the page and try again.")
	}
	if last.Enabled == setting.RebateEnabled && last.RateBasisPoints == bps && last.StartsAt == setting.StartsAt && last.EndsAt == setting.EndsAt && last.InviteeCapQuota == setting.InviteeCapQuota && last.Period == setting.Period {
		return nil
	}
	now := time.Now()
	return tx.Create(&AffiliateRebateRateChange{
		EffectiveAt: now.Unix(), EffectiveNanos: now.Nanosecond(), Enabled: setting.RebateEnabled, RateBasisPoints: bps, ChangedBy: changedBy,
		StartsAt: setting.StartsAt, EndsAt: setting.EndsAt, InviteeCapQuota: setting.InviteeCapQuota, Period: setting.Period,
	}).Error
}

// SQLite cannot lock a settings row before reading it. Serialize local
// saves and reloads, and still check the period in the DB across nodes.
var affiliateOptionMutex sync.Mutex

// AffiliateOptionsUpdate is the full invitation rebate settings form.
type AffiliateOptionsUpdate struct {
	Setting         operation_setting.AffiliateSetting
	StartNewPeriod  bool
	QuotaForInviter int
	QuotaForInvitee int
}

// UpdateAffiliateOptions persists the invitation rebate settings and, in the
// same transaction, records a rate-history entry when the rebate switch or
// rate changed. Later top-ups use the new rate; earlier top-ups keep theirs.
func UpdateAffiliateOptions(update AffiliateOptionsUpdate, changedBy int) error {
	if err := operation_setting.ValidateAffiliateSetting(update.Setting); err != nil {
		return err
	}
	if update.QuotaForInviter < 0 || update.QuotaForInvitee < 0 {
		return errors.New("invitation rewards cannot be negative")
	}
	basisPoints, err := operation_setting.AffiliateRebateBasisPoints(update.Setting.RebateRatePercent)
	if err != nil {
		return err
	}
	prefix := operation_setting.AffiliateSettingOptionPrefix
	affiliateOptionMutex.Lock()
	defer affiliateOptionMutex.Unlock()

	// Period zero represents the unbounded legacy ledger. Never charge
	// already earned historical rewards against a newly configured cap.
	expectedPeriod := update.Setting.Period
	if update.StartNewPeriod {
		if expectedPeriod >= common.MaxWalletQuota {
			return common.NewMessage("Invalid invitation reward limit or period.")
		}
		update.Setting.Period = max(1, expectedPeriod) + 1
	} else if expectedPeriod == 0 && (update.Setting.InviteeCapQuota > 0 || update.Setting.StartsAt > 0 || update.Setting.EndsAt > 0) {
		update.Setting.Period = 1
	}
	values := map[string]string{
		prefix + "starts_at":           strconv.FormatInt(update.Setting.StartsAt, 10),
		prefix + "ends_at":             strconv.FormatInt(update.Setting.EndsAt, 10),
		prefix + "invitee_cap_quota":   strconv.Itoa(update.Setting.InviteeCapQuota),
		prefix + "period":              strconv.Itoa(update.Setting.Period),
		prefix + "rebate_enabled":      strconv.FormatBool(update.Setting.RebateEnabled),
		prefix + "rebate_rate_percent": strconv.FormatFloat(update.Setting.RebateRatePercent, 'f', -1, 64),
		prefix + "min_transfer_quota":  strconv.Itoa(update.Setting.MinTransferQuota),
		prefix + "daily_request_limit": strconv.Itoa(update.Setting.DailyRequestLimit),
		prefix + "require_approval":    strconv.FormatBool(update.Setting.RequireApproval),
		prefix + "forfeit_on_reject":   strconv.FormatBool(update.Setting.ForfeitOnReject),
		"QuotaForInviter":              strconv.Itoa(update.QuotaForInviter),
		"QuotaForInvitee":              strconv.Itoa(update.QuotaForInvitee),
	}
	return updateOptionsBulkWithTx(values, func(tx *gorm.DB) error {
		return recordAffiliateRebateRateChange(tx, update.Setting, basisPoints, expectedPeriod, changedBy)
	})
}
