package operation_setting

import (
	"fmt"
	"math"
	"strconv"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/config"
	"github.com/shopspring/decimal"
)

const WalletMinPreConsumeOptionKey = "quota_setting.wallet_min_pre_consume_usd"

type QuotaSetting struct {
	EnableFreeModelPreConsume bool    `json:"enable_free_model_pre_consume"` // 是否对免费模型启用预消耗
	TrustQuotaUSD             float64 `json:"trust_quota_usd"`               // 钱包免预扣门槛，0 表示禁用
	PreConsumeMultiplier      float64 `json:"pre_consume_multiplier"`        // 预计输入费用的预扣倍率，仅影响预留
	WalletMinPreConsumeUSD    float64 `json:"wallet_min_pre_consume_usd"`    // 每个钱包请求的最低预留，0 表示禁用
}

// 默认配置
var quotaSetting = QuotaSetting{
	EnableFreeModelPreConsume: true,
	TrustQuotaUSD:             10,
	PreConsumeMultiplier:      1,
}

func init() {
	// 注册到全局配置管理器
	config.GlobalConfig.Register("quota_setting", &quotaSetting)
}

func GetQuotaSetting() *QuotaSetting {
	return &quotaSetting
}

// ValidateQuotaOption validates reservation settings before they are persisted.
func ValidateQuotaOption(key, value string) error {
	if key == WalletMinPreConsumeOptionKey {
		amount, err := strconv.ParseFloat(value, 64)
		if err == nil {
			common.OptionMapRWMutex.RLock()
			unit := common.QuotaPerUnit
			common.OptionMapRWMutex.RUnlock()
			_, err = walletReservationQuota(amount, unit)
		}
		if err != nil {
			return common.NewMessage("The minimum wallet reservation must be a finite non-negative USD amount within the per-request quota limit.")
		}
		return nil
	}
	if key != "quota_setting.trust_quota_usd" && key != "quota_setting.pre_consume_multiplier" {
		return nil
	}
	number, err := strconv.ParseFloat(value, 64)
	if err != nil || math.IsNaN(number) || math.IsInf(number, 0) || number < 0 {
		return fmt.Errorf("%s must be a finite non-negative number", key)
	}
	if key == "quota_setting.pre_consume_multiplier" && number == 0 {
		return fmt.Errorf("%s must be greater than zero", key)
	}
	return nil
}

// WalletMinPreConsumeQuota snapshots the amount and exchange unit together so
// a request uses the settings active when it enters wallet billing.
func WalletMinPreConsumeQuota() (int, error) {
	common.OptionMapRWMutex.RLock()
	amount, unit := quotaSetting.WalletMinPreConsumeUSD, common.QuotaPerUnit
	common.OptionMapRWMutex.RUnlock()
	return walletReservationQuota(amount, unit)
}

func walletReservationQuota(amount, unit float64) (int, error) {
	if amount == 0 {
		return 0, nil
	}
	if amount < 0 || math.IsNaN(amount) || math.IsInf(amount, 0) || unit <= 0 || math.IsNaN(unit) || math.IsInf(unit, 0) {
		return 0, fmt.Errorf("invalid wallet reservation amount or quota unit")
	}
	// Most amounts convert to whole quota units. When they do not, round
	// the exact decimal up so even a sub-unit minimum reserves one unit.
	quota := amount * unit
	if quota >= 1 && quota == math.Trunc(quota) {
		return common.QuotaFromFloatStrict(quota)
	}
	return common.QuotaFromDecimalStrict(decimal.NewFromFloat(amount).Mul(decimal.NewFromFloat(unit)).Ceil())
}

// InputPreConsumeMultiplier rejects invalid runtime settings as well as invalid saves.
func InputPreConsumeMultiplier() (float64, error) {
	multiplier := quotaSetting.PreConsumeMultiplier
	if multiplier <= 0 || math.IsNaN(multiplier) || math.IsInf(multiplier, 0) {
		return 0, fmt.Errorf("pre-consume multiplier must be a finite number greater than zero")
	}
	return multiplier, nil
}
