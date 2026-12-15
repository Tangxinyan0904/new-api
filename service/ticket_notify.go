package service

import (
	"errors"
	"fmt"
	"html"
	"strconv"
	"strings"
	"sync"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/service/authz"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/QuantumNous/new-api/setting/system_setting"
	"github.com/bytedance/gopkg/util/gopool"
)

// Independent notification limits keep ticket traffic from suppressing invoices.
const (
	NotifyTypeTicket  = "ticket"
	NotifyTypeInvoice = "invoice"
)

// NotifyTicketStaff tells every administrator who receives ticket notices
// that a ticket was opened (isNew) or that its owner replied, each in their
// saved language. It runs in the background.
func NotifyTicketStaff(ticket model.Ticket, username string, isNew bool) {
	gopool.Go(func() { sendTicketStaffNotices(ticket, username, isNew) })
}

func sendTicketStaffNotices(ticket model.Ticket, username string, isNew bool) {
	params := ticketNotifyParams(ticket, username, "/ticket-management/")
	subjectKey, contentKey := i18n.MsgTicketStaffReplySubject, i18n.MsgTicketStaffReplyContent
	if isNew {
		subjectKey, contentKey = i18n.MsgTicketStaffNewSubject, i18n.MsgTicketStaffNewContent
	}
	sendSupportStaffNotices(NotifyTypeTicket, authz.TicketRead, subjectKey, contentKey, params)
}

// NotifyInvoice is called only after the application or review has committed.
func NotifyInvoice(app model.InvoiceApplication) {
	if app.Status == model.InvoiceProcessing {
		return
	}
	gopool.Go(func() { sendInvoiceNotices(app) })
}

func sendInvoiceNotices(app model.InvoiceApplication) {
	// Never include contact details, invoice data, review notes or attachments.
	base := strings.TrimRight(system_setting.ServerAddress, "/")
	params := map[string]any{
		"Id":     app.ID,
		"Amount": fmt.Sprintf("%d.%02d", app.AmountCents/100, app.AmountCents%100),
		"Link":   base + "/invoices",
	}
	switch app.Status {
	case model.InvoicePending:
		params["Link"] = base + "/invoice-management"
		params["UserId"] = app.UserID
		sendSupportStaffNotices(NotifyTypeInvoice, authz.InvoiceRead, i18n.MsgInvoiceStaffNewSubject, i18n.MsgInvoiceStaffNewContent, params)
	case model.InvoiceIssued:
		notifySupportOwner(app.UserID, NotifyTypeInvoice, i18n.MsgInvoiceIssuedSubject, i18n.MsgInvoiceIssuedContent, params)
	case model.InvoiceRejected:
		notifySupportOwner(app.UserID, NotifyTypeInvoice, i18n.MsgInvoiceRejectedSubject, i18n.MsgInvoiceRejectedContent, params)
	}
}

func sendSupportStaffNotices(kind string, permission authz.Permission, subjectKey, contentKey string, params map[string]any) {
	render := func(lang string) (string, string) {
		return i18n.Translate(lang, subjectKey, params), i18n.Translate(lang, contentKey, params)
	}
	targets := &adminNoticeTargets{mailboxes: notificationMailboxes{}, webhooks: map[string]bool{}}
	var delivery sync.WaitGroup
	if address := operation_setting.GetTicketAdminEmail(); common.ValidEmailRecipient(address) {
		targets.mailboxes[strings.ToLower(address)] = true
		delivery.Go(func() {
			subject, content := render("")
			if err := common.SendEmail(subject, address, content); err != nil {
				common.SysLog(common.LogText("failed to email administrator for %s %v", kind, params["Id"]))
			}
		})
	}
	if hook := operation_setting.GetSupportWebhook(); hook.URL != "" {
		targets.webhooks[hook.URL] = true
		delivery.Go(func() {
			subject, content := render("")
			if err := sendSupportWebhook(hook.URL, hook.Secret, dto.NewNotify(kind, subject, content, nil)); err != nil {
				// HTTP transport errors may contain the full URL, including tokens.
				common.SysLog(common.LogText("failed to deliver administrator webhook for %s %v", kind, params["Id"]))
			}
		})
	}
	notifyAdmins(kind, func(id, role int, setting dto.UserSetting) bool {
		return receivesTicketNotices(role, setting) && authz.Can(id, role, permission)
	}, render, targets)
	delivery.Wait()
}

// receivesTicketNotices reports whether an administrator gets ticket notices.
// Until they choose, the root user does and other administrators do not.
func receivesTicketNotices(role int, setting dto.UserSetting) bool {
	if setting.TicketNotifyEnabled != nil {
		return *setting.TicketNotifyEnabled
	}
	return role == common.RoleRootUser
}

// NotifyTicketOwner tells the ticket owner that staff replied. It runs in the
// background.
func NotifyTicketOwner(ticket model.Ticket) {
	gopool.Go(func() {
		params := ticketNotifyParams(ticket, "", "/tickets/")
		notifySupportOwner(ticket.UserId, NotifyTypeTicket, i18n.MsgTicketUserReplySubject, i18n.MsgTicketUserReplyContent, params)
	})
}

func notifySupportOwner(userID int, kind, subjectKey, contentKey string, params map[string]any) {
	owner, err := model.GetUserById(userID, false)
	if err != nil {
		common.SysLog(common.LogText("failed to load owner of %s %v", kind, params["Id"]))
		return
	}
	setting := owner.GetSetting()
	subject := i18n.Translate(setting.Language, subjectKey, params)
	content := i18n.Translate(setting.Language, contentKey, params)
	if err := sendSupportOwnerNotice(owner.Id, owner.Email, setting, dto.NewNotify(kind, subject, content, nil)); err != nil {
		common.SysLog(common.LogText("failed to notify owner of %s %v", kind, params["Id"]))
	}
}

func sendSupportOwnerNotice(userID int, profileEmail string, setting dto.UserSetting, notice dto.Notify) error {
	profileEmail = strings.TrimSpace(profileEmail)
	if !common.ValidEmailRecipient(profileEmail) {
		profileEmail = ""
	}
	prefersEmail := setting.NotifyType == "" || setting.NotifyType == dto.NotifyTypeEmail
	if profileEmail == "" && prefersEmail {
		return nil
	}
	// Both deliveries belong to the same event and consume one notification.
	if err := reserveUserNotification(userID, notice.Type); err != nil {
		return err
	}
	if prefersEmail {
		emailed := notificationMailboxes{strings.ToLower(profileEmail): true}
		setting.NotificationEmail = strings.Join(emailed.remaining(setting.NotificationEmail), ";")
		if setting.NotificationEmail == "" {
			return sendEmailNotify(profileEmail, notice)
		}
	}
	if profileEmail == "" {
		return deliverUserNotification(userID, profileEmail, setting, notice)
	}
	var delivery sync.WaitGroup
	var emailErr error
	delivery.Go(func() { emailErr = sendEmailNotify(profileEmail, notice) })
	preferenceErr := deliverUserNotification(userID, profileEmail, setting, notice)
	delivery.Wait()
	return errors.Join(emailErr, preferenceErr)
}

// ticketNotifyParams escapes user-written text because email notices are sent
// as HTML.
func ticketNotifyParams(ticket model.Ticket, username, pagePath string) map[string]any {
	return map[string]any{
		"Id":       ticket.Id,
		"Subject":  html.EscapeString(ticket.Subject),
		"Username": html.EscapeString(username),
		"Link":     strings.TrimRight(system_setting.ServerAddress, "/") + pagePath + strconv.Itoa(ticket.Id),
	}
}
