package service

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/service/authz"
	"github.com/QuantumNous/new-api/setting/config"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/QuantumNous/new-api/setting/system_setting"
	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func TestTicketNoticesFollowEachAdministratorsSwitch(t *testing.T) {
	on, off := true, false
	for _, tc := range []struct {
		name     string
		role     int
		switched *bool
		want     bool
	}{
		{"root who never chose", common.RoleRootUser, nil, true},
		{"root who turned them off", common.RoleRootUser, &off, false},
		{"admin who never chose", common.RoleAdminUser, nil, false},
		{"admin who turned them on", common.RoleAdminUser, &on, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			assert.Equal(t, tc.want, receivesTicketNotices(tc.role, dto.UserSetting{TicketNotifyEnabled: tc.switched}))
		})
	}
}

// Intercept the provider request after the real notification and email routing.
type ticketMailboxRecorder struct {
	mu         sync.Mutex
	recipients []string
	messages   []string
}

func (m *ticketMailboxRecorder) RoundTrip(r *http.Request) (*http.Response, error) {
	var mail struct {
		To            []string
		Subject, HTML string
	}
	if err := common.DecodeJson(r.Body, &mail); err != nil {
		return nil, err
	}
	m.mu.Lock()
	m.recipients = append(m.recipients, mail.To...)
	m.messages = append(m.messages, mail.Subject+" "+mail.HTML)
	m.mu.Unlock()
	return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(`{"id":"test-message"}`))}, nil
}

func captureTicketMail(t *testing.T) *ticketMailboxRecorder {
	t.Helper()
	originalTransport, originalOptions := http.DefaultTransport, common.OptionMap
	originalRedis, originalLimit := common.RedisEnabled, constant.NotifyLimitCount
	originalWindow := constant.NotificationLimitDurationMinute
	mailbox := &ticketMailboxRecorder{}
	http.DefaultTransport = mailbox
	common.OptionMap = map[string]string{"EmailProvider": "resend", "ResendFrom": "sender@example.com", "ResendApiKey": "fixture"}
	common.RedisEnabled, constant.NotifyLimitCount = false, 100
	constant.NotificationLimitDurationMinute = 10
	t.Cleanup(func() {
		http.DefaultTransport, common.OptionMap = originalTransport, originalOptions
		common.RedisEnabled, constant.NotifyLimitCount = originalRedis, originalLimit
		constant.NotificationLimitDurationMinute = originalWindow
	})
	return mailbox
}

func setupSupportNotices(t *testing.T) *gorm.DB {
	t.Helper()
	require.NoError(t, i18n.Init())
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	sqlDB, err := db.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() { require.NoError(t, sqlDB.Close()) })
	require.NoError(t, db.AutoMigrate(&model.User{}))
	previousDB := model.DB
	model.DB = db
	t.Cleanup(func() { model.DB = previousDB })
	return db
}

func TestNewTicketNotifiesDedicatedMailboxAndSubscribedStaff(t *testing.T) {
	mailbox := captureTicketMail(t)
	db := setupSupportNotices(t)
	staff := model.User{Id: 8710, Username: "support", Email: "root@example.com", Role: common.RoleRootUser, Status: common.UserStatusEnabled}
	t.Cleanup(func() {
		notifyLimitStore.Delete("8710:ticket")
		notifyLimitStore.Delete("8711:ticket")
	})
	staff.SetSetting(dto.UserSetting{NotificationEmail: "Support <SHARED@example.com>;second@example.com"})
	require.NoError(t, db.Create(&staff).Error)

	const key = operation_setting.TicketAdminEmailOptionKey
	originalMailbox := operation_setting.GetTicketAdminEmail()
	t.Cleanup(func() { require.NoError(t, config.GlobalConfig.LoadFromDB(map[string]string{key: originalMailbox})) })
	require.NoError(t, config.GlobalConfig.LoadFromDB(map[string]string{key: "shared@example.com"}))
	ticket := model.Ticket{Id: 123, Subject: "API question", UserId: 456}
	sendTicketStaffNotices(ticket, "owner-without-email", true)
	assert.ElementsMatch(t, []string{"shared@example.com", "second@example.com"}, mailbox.recipients)

	staff.SetSetting(dto.UserSetting{NotificationEmail: "second@example.com"})
	require.NoError(t, db.Save(&staff).Error)
	mailbox.recipients = nil
	sendTicketStaffNotices(ticket, "owner-without-email", false)
	assert.ElementsMatch(t, []string{"shared@example.com", "second@example.com"}, mailbox.recipients)

	require.NoError(t, config.GlobalConfig.LoadFromDB(map[string]string{key: ""}))
	mailbox.recipients = nil
	// A subscription already at its limit cannot claim the mailbox on
	// behalf of another subscriber who can still receive the notice.
	constant.NotifyLimitCount = 1
	second := model.User{Id: 8711, Username: "otherstaff", AffCode: "otherstaff", Email: "second@example.com", Role: common.RoleRootUser, Status: common.UserStatusEnabled}
	require.NoError(t, db.Create(&second).Error)
	sendTicketStaffNotices(ticket, "owner-without-email", true)
	assert.Equal(t, []string{"second@example.com"}, mailbox.recipients)
}

func TestSupportStaffUsesBothDestinationsOncePerEvent(t *testing.T) {
	mailbox := captureTicketMail(t)
	db := setupSupportNotices(t)
	var mu sync.Mutex
	var deliveries []WebhookPayload
	const secret = "test-signing-key"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, http.MethodPost, r.Method)
		assert.Equal(t, "application/json", r.Header.Get("Content-Type"))
		assert.Empty(t, r.Header.Get("Authorization"))
		raw, err := io.ReadAll(r.Body)
		assert.NoError(t, err)
		mac := hmac.New(sha256.New, []byte(secret))
		mac.Write(raw)
		assert.Equal(t, hex.EncodeToString(mac.Sum(nil)), r.Header.Get("X-Webhook-Signature"))
		var body WebhookPayload
		assert.NoError(t, common.Unmarshal(raw, &body))
		assert.Positive(t, body.Timestamp)
		mu.Lock()
		deliveries = append(deliveries, body)
		mu.Unlock()
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	t.Cleanup(server.Close)
	fetch := system_setting.GetFetchSetting()
	client, worker, protection, lang, address := httpClient, system_setting.WorkerUrl, fetch.EnableSSRFProtection, common.DefaultLanguage, system_setting.ServerAddress
	httpClient, system_setting.WorkerUrl, fetch.EnableSSRFProtection, common.DefaultLanguage, system_setting.ServerAddress = server.Client(), "", false, "zh-CN", "https://gateway.example/"
	t.Cleanup(func() {
		httpClient, system_setting.WorkerUrl, fetch.EnableSSRFProtection, common.DefaultLanguage, system_setting.ServerAddress = client, worker, protection, lang, address
	})
	const hookKey, emailKey = operation_setting.SupportWebhookOptionKey, operation_setting.TicketAdminEmailOptionKey
	original := config.GlobalConfig.ExportAllConfigs()
	t.Cleanup(func() {
		require.NoError(t, config.GlobalConfig.LoadFromDB(map[string]string{hookKey: original[hookKey], emailKey: original[emailKey]}))
	})
	raw, err := common.Marshal(operation_setting.SupportWebhook{URL: server.URL, Secret: secret})
	require.NoError(t, err)
	require.NoError(t, config.GlobalConfig.LoadFromDB(map[string]string{hookKey: string(raw), emailKey: "desk@example.com"}))
	staff := model.User{Id: 8714, Username: "support", Role: common.RoleRootUser, Status: common.UserStatusEnabled}
	staff.SetSetting(dto.UserSetting{NotifyType: dto.NotifyTypeWebhook, WebhookUrl: server.URL})
	require.NoError(t, db.Create(&staff).Error)
	t.Cleanup(func() {
		notifyLimitStore.Delete("8714:ticket")
		notifyLimitStore.Delete("8714:invoice")
	})
	ticket := model.Ticket{Id: 123, Subject: "API question", UserId: 456}
	sendTicketStaffNotices(ticket, "owner", true)
	sendTicketStaffNotices(ticket, "owner", false)
	sendInvoiceNotices(model.InvoiceApplication{ID: 789, UserID: 456, AmountCents: 3005, Status: model.InvoicePending, Contact: "private-phone", Details: "tax-id"})
	require.Equal(t, []string{"desk@example.com", "desk@example.com", "desk@example.com"}, mailbox.recipients)
	mu.Lock()
	defer mu.Unlock()
	require.Len(t, deliveries, 3)
	assert.Equal(t, "ticket", deliveries[0].Type)
	assert.Equal(t, "ticket", deliveries[1].Type)
	assert.NotEqual(t, deliveries[0].Title, deliveries[1].Title)
	assert.Contains(t, deliveries[1].Content, "https://gateway.example/ticket-management/123")
	assert.Equal(t, "invoice", deliveries[2].Type)
	assert.Contains(t, deliveries[2].Title, "#789")
	assert.Contains(t, deliveries[2].Content, "30.05")
	assert.Contains(t, deliveries[2].Content, "https://gateway.example/invoice-management")
	for i, body := range deliveries {
		assert.Equal(t, body.Title+" "+body.Content, mailbox.messages[i])
		assert.NotContains(t, body.Content, "private-phone")
		assert.NotContains(t, body.Content, "tax-id")
	}
}

func TestSupportWebhookRechecksNetworkPolicyAndDoesNotForwardRedirects(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		assert.Equal(t, "/notify", r.URL.Path)
		assert.Empty(t, r.Header.Get("X-Webhook-Signature"))
		if r.URL.Path == "/notify" {
			http.Redirect(w, r, "/different-recipient", http.StatusTemporaryRedirect)
		}
	}))
	t.Cleanup(server.Close)
	fetch := system_setting.GetFetchSetting()
	previous, client, protected, worker := *fetch, httpClient, ssrfProtectedHTTPClient, system_setting.WorkerUrl
	t.Cleanup(func() {
		*fetch, httpClient, ssrfProtectedHTTPClient, system_setting.WorkerUrl = previous, client, protected, worker
	})
	httpClient, ssrfProtectedHTTPClient, system_setting.WorkerUrl = server.Client(), server.Client(), server.URL+"/worker"
	notice := dto.NewNotify(NotifyTypeTicket, "New ticket", "Open ticket #123", nil)
	fetch.EnableSSRFProtection = false
	require.ErrorContains(t, sendSupportWebhook(server.URL+"/notify", "", notice), "status code: 307")
	*fetch = system_setting.FetchSetting{EnableSSRFProtection: true}
	require.ErrorContains(t, sendSupportWebhook(server.URL+"/notify", "", notice), "request reject")
	assert.EqualValues(t, 1, calls.Load())
}

func TestInvoiceNotificationsRespectReadAccessAndOnlyNotifyOwnerOfFinalDecisions(t *testing.T) {
	mailbox := captureTicketMail(t)
	db := setupSupportNotices(t)
	master := common.IsMasterNode
	common.IsMasterNode = true
	t.Cleanup(func() { common.IsMasterNode = master })
	require.NoError(t, db.AutoMigrate(&model.CasbinRule{}, &model.AuthzRole{}))
	require.NoError(t, authz.Init(db))
	on := true
	for i, name := range []string{"owner", "finance", "restricted", "unsubscribed"} {
		user := model.User{Id: 8720 + i, Username: name, AffCode: name, Role: common.RoleAdminUser, Email: name + "@example.com", Status: common.UserStatusEnabled}
		switch name {
		case "owner":
			user.Role = common.RoleCommonUser
			user.SetSetting(dto.UserSetting{Language: "en", NotificationEmail: "OWNER@example.com"})
		case "finance", "restricted":
			user.SetSetting(dto.UserSetting{Language: "zhTW", TicketNotifyEnabled: &on})
		}
		require.NoError(t, db.Create(&user).Error)
	}
	t.Cleanup(func() {
		for _, key := range []string{"8720:invoice", "8721:invoice", "8722:invoice", "8723:invoice"} {
			notifyLimitStore.Delete(key)
		}
	})
	require.NoError(t, authz.SetUserPermissions(8722, authz.PermissionsMap{authz.ResourceInvoice: {authz.ActionRead: false}}))
	app := model.InvoiceApplication{ID: 980, UserID: 8720, Status: model.InvoicePending, AmountCents: 12345, Note: "private-note", Details: "private-tax-id"}
	sendInvoiceNotices(app)
	require.Equal(t, []string{"finance@example.com"}, mailbox.recipients)
	assert.Contains(t, mailbox.messages[0], "發票")
	app.Status = model.InvoiceProcessing
	sendInvoiceNotices(app)
	assert.Len(t, mailbox.recipients, 1)
	app.Status = model.InvoiceIssued
	sendInvoiceNotices(app)
	app.ID++
	app.Status = model.InvoiceRejected
	sendInvoiceNotices(app)
	require.Equal(t, []string{"finance@example.com", "owner@example.com", "owner@example.com"}, mailbox.recipients)
	assert.Contains(t, mailbox.messages[1], "issued")
	assert.Contains(t, mailbox.messages[2], "rejected")
	for _, message := range mailbox.messages[1:] {
		assert.Contains(t, message, "123.45")
		assert.Contains(t, message, "/invoices")
		assert.NotContains(t, message, "private-")
	}
}

func TestTicketReplyEmailsDependOnProfileMailbox(t *testing.T) {
	mailbox := captureTicketMail(t)
	t.Cleanup(func() { notifyLimitStore.Delete("8712:ticket") })
	webhook := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	t.Cleanup(webhook.Close)
	previousClient, previousWorker := httpClient, system_setting.WorkerUrl
	fetch := system_setting.GetFetchSetting()
	previousProtection := fetch.EnableSSRFProtection
	httpClient, system_setting.WorkerUrl, fetch.EnableSSRFProtection = webhook.Client(), "", false
	t.Cleanup(func() {
		httpClient, system_setting.WorkerUrl, fetch.EnableSSRFProtection = previousClient, previousWorker, previousProtection
	})
	for _, tc := range []struct {
		name, profile, preferred, channel string
		recipients                        []string
		channelError                      bool
	}{
		{"profile only", "owner@example.com", "", "", []string{"owner@example.com"}, false},
		{"overlapping email preferences", "owner@example.com", "OWNER@example.com;backup@example.com", dto.NotifyTypeEmail, []string{"owner@example.com", "backup@example.com"}, false},
		{"missing profile skips all mail", "", "backup@example.com", dto.NotifyTypeEmail, nil, false},
		{"malformed profile cannot expand into multiple recipients", "owner@example.com;other@example.com", "", "", nil, false},
		{"profile still notified when webhook fails", "owner@example.com", "", dto.NotifyTypeWebhook, []string{"owner@example.com"}, true},
		{"missing profile still attempts webhook", "", "", dto.NotifyTypeWebhook, nil, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			mailbox.recipients = nil
			err := sendSupportOwnerNotice(8712, tc.profile, dto.UserSetting{NotifyType: tc.channel, NotificationEmail: tc.preferred, WebhookUrl: webhook.URL}, dto.NewNotify(NotifyTypeTicket, "Reply", "Open your ticket", nil))
			if tc.channelError {
				assert.ErrorContains(t, err, "status code: 503")
			} else {
				require.NoError(t, err)
			}
			assert.ElementsMatch(t, tc.recipients, mailbox.recipients)
		})
	}
}
