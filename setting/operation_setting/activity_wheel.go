package operation_setting

import (
	"math"
	"sync/atomic"

	"github.com/QuantumNous/new-api/common"
	"github.com/shopspring/decimal"
)

const WheelOptionKey = "activity_wheel"
const WheelThresholdUSD = 50

type WheelPrize struct {
	AmountUSD float64 `json:"amount_usd"`
	Weight    int     `json:"weight"`
}

type WheelConfig struct {
	StartsAt int64        `json:"starts_at,omitempty"`
	EndsAt   int64        `json:"ends_at,omitempty"`
	Enabled  bool         `json:"enabled"`
	Prizes   []WheelPrize `json:"prizes"`
}

// Readers share an immutable prize pool, replaced as a whole on an option update.
var wheelConfig atomic.Pointer[WheelConfig]

func GetWheelConfig() WheelConfig {
	if config := wheelConfig.Load(); config != nil {
		return *config
	}
	return WheelConfig{Prizes: []WheelPrize{}}
}

func parseWheelConfig(value string) (WheelConfig, error) {
	var input struct {
		StartsAt int64 `json:"starts_at"`
		EndsAt   int64 `json:"ends_at"`
		Enabled  *bool `json:"enabled"`
		Prizes   []struct {
			AmountUSD *float64 `json:"amount_usd"`
			Weight    int      `json:"weight"`
		} `json:"prizes"`
	}
	if len(value) > 8192 || common.UnmarshalJsonStr(value, &input) != nil || input.Enabled == nil || input.Prizes == nil || len(input.Prizes) > 32 || (*input.Enabled && len(input.Prizes) == 0) {
		return WheelConfig{}, common.NewMessage("Configure up to 32 prizes and add at least one before enabling the wheel.")
	}
	if err := ValidateActivityWindow(input.StartsAt, input.EndsAt); err != nil {
		return WheelConfig{}, err
	}
	result := WheelConfig{Enabled: *input.Enabled, StartsAt: input.StartsAt, EndsAt: input.EndsAt, Prizes: make([]WheelPrize, 0, len(input.Prizes))}
	for _, p := range input.Prizes {
		if p.AmountUSD == nil || math.IsNaN(*p.AmountUSD) || math.IsInf(*p.AmountUSD, 0) || *p.AmountUSD < 0 || *p.AmountUSD > 1_000_000 || p.Weight < 1 || p.Weight > 1_000_000 {
			return WheelConfig{}, common.NewMessage("Prize amounts must be between 0 and 1,000,000 USD and weights must be whole numbers from 1 to 1,000,000.")
		}
		usd := decimal.NewFromFloat(*p.AmountUSD)
		if usd.Exponent() < -6 {
			return WheelConfig{}, common.NewMessage("The prize amount must convert to whole quota units and have at most six decimal places.")
		}
		result.Prizes = append(result.Prizes, WheelPrize{AmountUSD: *p.AmountUSD, Weight: p.Weight})
	}
	return result, nil
}

func (config WheelConfig) ValidateQuotaUnit(unit float64) error {
	if unit <= 0 || math.IsNaN(unit) || math.IsInf(unit, 0) {
		return common.NewMessage("Invalid wheel quota conversion.")
	}
	for _, prize := range config.Prizes {
		quota := decimal.NewFromFloat(prize.AmountUSD).Mul(decimal.NewFromFloat(unit))
		if !quota.IsInteger() {
			return common.NewMessage("The prize amount must convert to whole quota units and have at most six decimal places.")
		}
		if _, err := common.WalletQuotaFromDecimalStrict(quota); err != nil {
			return common.NewMessage("Wallet quota limit exceeded")
		}
	}
	return nil
}

// Reload only the persisted prize definitions. Their USD denomination does
// not depend on the order in which nodes load the site's quota unit setting.
func LoadWheelConfig(value string) error {
	config, err := parseWheelConfig(value)
	if err == nil {
		wheelConfig.Store(&config)
	}
	return err
}

func ValidateWheelConfig(value string) error {
	config, err := parseWheelConfig(value)
	if err != nil {
		return err
	}
	common.OptionMapRWMutex.RLock()
	unit := common.QuotaPerUnit
	common.OptionMapRWMutex.RUnlock()
	return config.ValidateQuotaUnit(unit)
}
