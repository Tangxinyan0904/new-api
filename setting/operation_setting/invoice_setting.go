package operation_setting

import (
	"math"
	"regexp"
	"strconv"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/config"
)

const (
	InvoiceRateOptionKey            = "invoice_setting.admin_credit_cny_per_usd"
	InvoiceMinimumRechargeOptionKey = "invoice_setting.minimum_recharge_cny"
)

var invoiceCNYAmountPattern = regexp.MustCompile(`^[0-9]+(\.[0-9]{1,2})?$`)

type InvoiceSettings struct {
	MinimumRechargeCNY   string  `json:"minimum_recharge_cny"`
	AdminCreditCNYPerUSD float64 `json:"admin_credit_cny_per_usd"`
}

var invoiceSettings = InvoiceSettings{AdminCreditCNYPerUSD: 7, MinimumRechargeCNY: "0"}

func init() { config.GlobalConfig.Register("invoice_setting", &invoiceSettings) }

func GetInvoiceSettings() InvoiceSettings {
	common.OptionMapRWMutex.RLock()
	defer common.OptionMapRWMutex.RUnlock()
	return invoiceSettings
}

// ParseInvoiceMinimumRecharge converts plain CNY text directly to safe integer cents.
func ParseInvoiceMinimumRecharge(value string) (int64, error) {
	if invoiceCNYAmountPattern.MatchString(value) {
		whole, fraction, _ := strings.Cut(value, ".")
		cents, err := strconv.ParseUint(whole+(fraction + "00")[:2], 10, 53)
		if err == nil {
			return int64(cents), nil
		}
	}
	return 0, common.NewMessage("Enter a non-negative CNY amount with at most two decimal places")
}

func ValidateInvoiceRate(value string) error {
	rate, err := strconv.ParseFloat(value, 64)
	if err != nil || !(rate > 0) || math.IsInf(rate, 0) {
		return common.NewMessage("Exchange rate must be greater than 0")
	}
	return nil
}

// InvoiceConversionSnapshot returns the quota unit and CNY rate together.
// Manual credits retain their recorded rate. Lifetime usage is valued at the current rate.
func InvoiceConversionSnapshot() (quotaPerUSD, cnyPerUSD float64) {
	common.OptionMapRWMutex.RLock()
	defer common.OptionMapRWMutex.RUnlock()
	return common.QuotaPerUnit, invoiceSettings.AdminCreditCNYPerUSD
}
