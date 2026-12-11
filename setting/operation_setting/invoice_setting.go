package operation_setting

import (
	"math"
	"strconv"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/config"
)

const InvoiceRateOptionKey = "invoice_setting.admin_credit_cny_per_usd"

type InvoiceSettings struct {
	AdminCreditCNYPerUSD float64 `json:"admin_credit_cny_per_usd"`
}

var invoiceSettings = InvoiceSettings{AdminCreditCNYPerUSD: 7}

func init() { config.GlobalConfig.Register("invoice_setting", &invoiceSettings) }

func GetInvoiceSettings() InvoiceSettings {
	common.OptionMapRWMutex.RLock()
	defer common.OptionMapRWMutex.RUnlock()
	return invoiceSettings
}

func ValidateInvoiceRate(value string) error {
	rate, err := strconv.ParseFloat(value, 64)
	if err != nil || !(rate > 0) || math.IsInf(rate, 0) {
		return common.NewMessage("Exchange rate must be greater than 0")
	}
	return nil
}

// InvoiceConversionSnapshot reads both dimensions of one admin credit together.
// Each ledger entry retains these values when subsequent settings change.
func InvoiceConversionSnapshot() (quotaPerUSD, cnyPerUSD float64) {
	common.OptionMapRWMutex.RLock()
	defer common.OptionMapRWMutex.RUnlock()
	return common.QuotaPerUnit, invoiceSettings.AdminCreditCNYPerUSD
}
