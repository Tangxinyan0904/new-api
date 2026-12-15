package operation_setting

import (
	"net/url"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/config"
)

const (
	TicketAdminEmailOptionKey   = "ticket_setting.admin_email"
	SupportWebhookOptionKey     = "ticket_setting.admin_webhook"
	SupportWebhookConfiguredKey = "SupportWebhookConfigured"
)

// The endpoint and signing key must be replaced together. Changing the
// destination must never reuse the previous recipient's secret.
type SupportWebhook struct {
	URL    string `json:"url"`
	Secret string `json:"secret"`
}

// TicketSetting configures support tickets.
type TicketSetting struct {
	// DailyLimit caps how many tickets a user can open in any 24 hours,
	// closed tickets included. Zero or less means no limit.
	DailyLimit   int    `json:"daily_limit"`
	AdminEmail   string `json:"admin_email"`
	AdminWebhook string `json:"admin_webhook"`
}

var ticketSetting = TicketSetting{
	DailyLimit: 3,
}

func init() {
	config.GlobalConfig.Register("ticket_setting", &ticketSetting)
}

// GetTicketDailyLimit returns how many tickets a user can open in 24 hours;
// zero or less means no limit.
func GetTicketDailyLimit() int {
	return ticketSetting.DailyLimit
}

// GetTicketAdminEmail returns the shared mailbox for ticket and invoice alerts.
func GetTicketAdminEmail() string {
	common.OptionMapRWMutex.RLock()
	defer common.OptionMapRWMutex.RUnlock()
	return ticketSetting.AdminEmail
}

func ParseSupportWebhook(value string) (SupportWebhook, error) {
	var hook SupportWebhook
	if value == "" {
		return hook, nil
	}
	if common.UnmarshalJsonStr(value, &hook) != nil || utf8.RuneCountInString(hook.URL) > 4096 ||
		strings.ContainsAny(hook.URL, "#\\") || strings.ContainsFunc(hook.URL, unicode.IsSpace) {
		return SupportWebhook{}, common.NewMessage("Invalid Webhook URL")
	}
	u, err := url.Parse(hook.URL)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" || u.User != nil || strings.HasSuffix(u.Host, ":") {
		return SupportWebhook{}, common.NewMessage("Invalid Webhook URL")
	}
	if port := u.Port(); port != "" {
		if n, err := strconv.Atoi(port); err != nil || n < 1 || n > 65535 {
			return SupportWebhook{}, common.NewMessage("Invalid Webhook URL")
		}
	}
	if utf8.RuneCountInString(hook.Secret) > 256 || strings.ContainsFunc(hook.Secret, unicode.IsControl) {
		return SupportWebhook{}, common.NewMessage("Invalid Webhook secret")
	}
	return hook, nil
}

func GetSupportWebhook() SupportWebhook {
	common.OptionMapRWMutex.RLock()
	value := ticketSetting.AdminWebhook
	common.OptionMapRWMutex.RUnlock()
	// A malformed stored option must not cause a partial or unsigned delivery.
	hook, _ := ParseSupportWebhook(value)
	return hook
}
