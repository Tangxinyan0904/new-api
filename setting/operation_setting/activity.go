package operation_setting

import (
	"sync/atomic"

	"github.com/QuantumNous/new-api/common"
)

// Activity times are absolute Unix seconds. Zero keeps legacy configurations
// open-ended. Adjacent periods never count the same settlement twice.
func ValidateActivityWindow(startsAt, endsAt int64) error {
	const latest = 253402271999 // 9999-12-31 23:59:59 UTC+8
	if startsAt < 0 || endsAt < 0 || startsAt > latest || endsAt > latest || (endsAt > 0 && startsAt >= endsAt) {
		return common.NewMessage("The activity end time must be later than its start time.")
	}
	return nil
}

func ActivityActive(enabled bool, startsAt, endsAt, at int64) bool {
	return enabled && at >= startsAt && (endsAt == 0 || at < endsAt)
}

const UsageCashbackOptionKey = "activity_usage_cashback"

type UsageCashbackConfig struct {
	Enabled         bool    `json:"enabled"`
	StartsAt        int64   `json:"starts_at"`
	EndsAt          int64   `json:"ends_at"`
	RatePercent     float64 `json:"rate_percent"`
	DailyCapQuota   int     `json:"daily_cap_quota"`
	RateBasisPoints int     `json:"-"`
}

var usageCashback atomic.Pointer[UsageCashbackConfig]

func GetUsageCashbackConfig() UsageCashbackConfig {
	if config := usageCashback.Load(); config != nil {
		return *config
	}
	return UsageCashbackConfig{}
}

func ParseUsageCashbackConfig(value string) (UsageCashbackConfig, error) {
	var input struct {
		Enabled       *bool   `json:"enabled"`
		StartsAt      int64   `json:"starts_at"`
		EndsAt        int64   `json:"ends_at"`
		RatePercent   float64 `json:"rate_percent"`
		DailyCapQuota int     `json:"daily_cap_quota"`
	}
	if len(value) > 2048 || common.UnmarshalJsonStr(value, &input) != nil || input.Enabled == nil || input.DailyCapQuota < 0 || input.DailyCapQuota > common.MaxWalletQuota {
		return UsageCashbackConfig{}, common.NewMessage("Invalid cashback settings.")
	}
	if err := ValidateActivityWindow(input.StartsAt, input.EndsAt); err != nil {
		return UsageCashbackConfig{}, err
	}
	bps, err := AffiliateRebateBasisPoints(input.RatePercent)
	if err != nil || (*input.Enabled && bps == 0) {
		return UsageCashbackConfig{}, common.NewMessage("Set a cashback rate above 0% and up to 100% with at most two decimal places.")
	}
	return UsageCashbackConfig{
		Enabled: *input.Enabled, StartsAt: input.StartsAt, EndsAt: input.EndsAt,
		RatePercent: input.RatePercent, DailyCapQuota: input.DailyCapQuota, RateBasisPoints: bps,
	}, nil
}

func LoadUsageCashbackConfig(value string) error {
	config, err := ParseUsageCashbackConfig(value)
	if err != nil {
		return err
	}
	usageCashback.Store(&config)
	return nil
}
