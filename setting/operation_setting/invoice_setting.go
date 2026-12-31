package operation_setting

import (
	"math"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/config"
)

const (
	InvoicePolicyOptionKey  = "invoice_setting.application_policy"
	InvoiceConfirmationText = "我已阅读完成并知晓协议内容"
	DefaultInvoiceAgreement = `无论金额大小及后续用途
NikoAPI都只管帮发渠道那边开出
渠道开出后可包在网上查验到
开出后的后续用途和会不会有稽查异常预警疑点
这些后续问题渠道是一概不保证的没有任何售后
同样也不担责也无售后和保证！
这些问题先讲明白告知说好
坦诚以待 如果后续出现此类问题 不用反馈
请知悉！ 避免后续有纠纷和牵扯之类的
请考虑好能接受再开 开出既代表接受和知晓`
	InvoiceRateOptionKey            = "invoice_setting.admin_credit_cny_per_usd"
	InvoiceMinimumRechargeOptionKey = "invoice_setting.minimum_recharge_cny"
)

var invoiceCNYAmountPattern = regexp.MustCompile(`^[0-9]+(\.[0-9]{1,2})?$`)

// CNY values are stored in cents, and the percentage uses hundredths of a
// percent. A single option keeps the two thresholds and both switches atomic.
type InvoiceFeeSchedule struct {
	LowerCents     int64 `json:"lower_cents"`
	UpperCents     int64 `json:"upper_cents"`
	FirstFeeCents  int64 `json:"first_fee_cents"`
	SecondFeeCents int64 `json:"second_fee_cents"`
	RateBPS        int64 `json:"rate_bps"`
}

type InvoicePolicy struct {
	FeeEnabled       bool               `json:"fee_enabled"`
	Fees             InvoiceFeeSchedule `json:"fees"`
	AgreementEnabled bool               `json:"agreement_enabled"`
	Agreement        string             `json:"agreement"`
}

func ParseInvoicePolicy(raw string) (*InvoicePolicy, error) {
	var policy *InvoicePolicy
	if common.UnmarshalJsonStr(raw, &policy) != nil || policy == nil {
		return nil, common.NewMessage("Invalid invoice settings")
	}
	f := policy.Fees
	if f.LowerCents <= 0 || f.UpperCents <= f.LowerCents || f.UpperCents > common.MaxWalletQuota {
		return nil, common.NewMessage("The first invoice threshold must be positive and lower than the second.")
	}
	if f.FirstFeeCents < 0 || f.FirstFeeCents > common.MaxWalletQuota || f.SecondFeeCents < 0 || f.SecondFeeCents > common.MaxWalletQuota || f.RateBPS < 0 || f.RateBPS > 10000 {
		return nil, common.NewMessage("Fixed fees must be non-negative and the percentage must be between 0 and 100.")
	}
	if (policy.AgreementEnabled && strings.TrimSpace(policy.Agreement) == "") || utf8.RuneCountInString(policy.Agreement) > 4000 {
		return nil, common.NewMessage("Enter an invoice agreement of up to 4,000 characters.")
	}
	return policy, nil
}

type InvoiceSettings struct {
	ApplicationPolicy    string  `json:"application_policy"`
	MinimumRechargeCNY   string  `json:"minimum_recharge_cny"`
	AdminCreditCNYPerUSD float64 `json:"admin_credit_cny_per_usd"`
}

var invoiceSettings = InvoiceSettings{AdminCreditCNYPerUSD: 7, MinimumRechargeCNY: "0"}

func init() {
	defaults, err := common.Marshal(InvoicePolicy{
		Fees:      InvoiceFeeSchedule{LowerCents: 10000, UpperCents: 50000},
		Agreement: DefaultInvoiceAgreement,
	})
	if err != nil {
		panic(err)
	}
	invoiceSettings.ApplicationPolicy = string(defaults)
	config.GlobalConfig.Register("invoice_setting", &invoiceSettings)
}

func GetInvoiceSettings() InvoiceSettings {
	settings, _ := InvoiceSettingsSnapshot()
	return settings
}

// Take the wallet unit and invoicing rules under the same settings lock.
func InvoiceSettingsSnapshot() (InvoiceSettings, float64) {
	common.OptionMapRWMutex.RLock()
	defer common.OptionMapRWMutex.RUnlock()
	return invoiceSettings, common.QuotaPerUnit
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
	settings, unit := InvoiceSettingsSnapshot()
	return unit, settings.AdminCreditCNYPerUSD
}
