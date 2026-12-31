package router

import (
	"bytes"
	"fmt"
	"image"
	"image/png"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/service/authz"
	"github.com/QuantumNous/new-api/setting/config"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type invoiceTestUpload struct {
	field, name string
	data        []byte
}

func invoiceHTTPForm(t *testing.T, fields map[string]string, uploads ...invoiceTestUpload) (io.Reader, string) {
	t.Helper()
	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	for k, v := range fields {
		require.NoError(t, w.WriteField(k, v))
	}
	for _, f := range uploads {
		part, err := w.CreateFormFile(f.field, f.name)
		require.NoError(t, err)
		_, err = part.Write(f.data)
		require.NoError(t, err)
	}
	require.NoError(t, w.Close())
	return &buf, w.FormDataContentType()
}

type invoiceTestMail struct {
	To   []string
	HTML string
}

type invoiceMailbox chan invoiceTestMail

func (m invoiceMailbox) RoundTrip(req *http.Request) (*http.Response, error) {
	defer req.Body.Close()
	var message invoiceTestMail
	if err := common.DecodeJson(req.Body, &message); err != nil {
		return nil, err
	}
	m <- message
	return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(`{"id":"invoice-test"}`))}, nil
}

func TestInvoiceHTTPApplicationsAndPrivateFiles(t *testing.T) {
	setupRelayRouterTestDB(t)
	require.NoError(t, i18n.Init())
	mailbox := make(invoiceMailbox, 4)
	oldTransport, oldLimit, oldOptions := http.DefaultTransport, constant.NotifyLimitCount, common.OptionMap
	http.DefaultTransport, constant.NotifyLimitCount = mailbox, 100
	common.OptionMap = map[string]string{"EmailProvider": "resend", "ResendFrom": "notify@example.com", "ResendApiKey": "fixture"}
	t.Cleanup(func() {
		http.DefaultTransport, constant.NotifyLimitCount, common.OptionMap = oldTransport, oldLimit, oldOptions
	})
	expectNotice := func(t *testing.T, recipient, page string) {
		t.Helper()
		select {
		case mail := <-mailbox:
			assert.Equal(t, []string{recipient}, mail.To)
			assert.Contains(t, mail.HTML, page)
			assert.Contains(t, mail.HTML, "1.50")
			assert.NotContains(t, mail.HTML, "Private business details")
			assert.NotContains(t, mail.HTML, "buyer@example.test")
		case <-time.After(5 * time.Second):
			t.Fatalf("missing invoice email to %s", recipient)
		}
	}
	const minimumKey = operation_setting.InvoiceMinimumRechargeOptionKey
	previousSettings := operation_setting.GetInvoiceSettings()
	previousUnit := common.QuotaPerUnit
	common.QuotaPerUnit = 100
	t.Cleanup(func() {
		common.QuotaPerUnit = previousUnit
		assert.NoError(t, config.GlobalConfig.LoadFromDB(map[string]string{
			minimumKey:                               previousSettings.MinimumRechargeCNY,
			operation_setting.InvoiceRateOptionKey:   strconv.FormatFloat(previousSettings.AdminCreditCNYPerUSD, 'f', -1, 64),
			operation_setting.InvoicePolicyOptionKey: previousSettings.ApplicationPolicy,
		}))
	})
	require.NoError(t, config.GlobalConfig.LoadFromDB(map[string]string{minimumKey: "0", operation_setting.InvoiceRateOptionKey: "3"}))
	require.NoError(t, model.DB.AutoMigrate(&model.UserSession{}, &model.UserAccessToken{}, &model.CasbinRule{}, &model.AuditLog{}, &model.TopUp{}, &model.SubscriptionOrder{}, &model.InvoiceApplication{}, &model.InvoiceFile{}, &model.InvoiceAdjustment{}))
	engine := gin.New()
	SetApiRouter(engine)
	newUser := func(name string, role int) (int, string) {
		user := model.User{Username: name, Email: name + "@example.com", Role: role, AuthVersion: 1, Status: common.UserStatusEnabled, Group: "default", AffCode: name}
		require.NoError(t, model.DB.Create(&user).Error)
		bundle, err := service.CreateLoginSession(user.Id, "password", "127.0.0.1", "invoice-test")
		require.NoError(t, err)
		return user.Id, bundle.AccessToken
	}
	ownerID, owner := newUser("i-owner", common.RoleCommonUser)
	_, other := newUser("i-other", common.RoleCommonUser)
	rootID, finance := newUser("i-root", common.RoleRootUser)
	send := func(method, path, key, contentType string, body io.Reader) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "/api/invoice"+path, body)
		if key != "" {
			req.Header.Set("Authorization", "Bearer "+key)
		}
		if contentType != "" {
			req.Header.Set("Content-Type", contentType)
		}
		rec := httptest.NewRecorder()
		engine.ServeHTTP(rec, req)
		return rec
	}
	assert.Equal(t, 401, send("GET", "/self", "", "", nil).Code)
	assert.Equal(t, 403, send("GET", "/admin", owner, "", nil).Code)
	adjust := func(cents int) *httptest.ResponseRecorder {
		return send("POST", "/admin/adjustments", finance, "application/json", strings.NewReader(fmt.Sprintf(`{"user_id":%d,"amount_cents":%d,"note":"Test opening balance"}`, ownerID, cents)))
	}
	// Having both a successful recharge and a manual wallet credit is enough
	// to meet the minimum, even though no billable consumption has occurred.
	require.NoError(t, model.DB.Create(&model.TopUp{UserId: ownerID, TradeNo: "invoice-recharge", Amount: 1, Money: 0.8, Status: common.TopUpStatusSuccess, PaymentProvider: model.PaymentProviderEpay}).Error)
	_, err := model.AdjustUserQuota(ownerID, rootID, common.RoleRootUser, "add", 10)
	require.NoError(t, err)
	require.NoError(t, config.GlobalConfig.LoadFromDB(map[string]string{minimumKey: "1.10"}))
	var summary struct{ Data model.InvoiceSummary }
	res := send("GET", "/summary", owner, "", nil)
	require.Equal(t, http.StatusOK, res.Code)
	require.NoError(t, common.Unmarshal(res.Body.Bytes(), &summary))
	assert.EqualValues(t, 80, summary.Data.PaidCents)
	assert.EqualValues(t, 30, summary.Data.ManualCents)
	assert.Zero(t, summary.Data.RechargeShortfallCents)
	assert.Zero(t, summary.Data.ConsumedCents)
	assert.Zero(t, summary.Data.AvailableCents)
	var picture bytes.Buffer
	require.NoError(t, png.Encode(&picture, image.NewRGBA(image.Rect(0, 0, 1, 1))))
	support := invoiceTestUpload{field: "files", name: "sample.png", data: picture.Bytes()}
	fields := map[string]string{"amount_cents": "1", "expected_date": "2026-12-15", "contact": "buyer@example.test", "details": "Private business details", "user_id": fmt.Sprint(rootID)}
	body, typ := invoiceHTTPForm(t, fields)
	unspent := send("POST", "/self", owner, typ, body)
	require.Equal(t, http.StatusConflict, unspent.Code, unspent.Body.String())
	assert.Contains(t, unspent.Body.String(), "Invoice amount exceeds the available allowance")
	// 50 used quota / 100 units per USD × 3 CNY = exactly 150 cents.
	require.NoError(t, model.DB.Model(&model.User{}).Where("id = ?", ownerID).Update("used_quota", 50).Error)
	res = send("GET", "/summary", owner, "", nil)
	require.Equal(t, http.StatusOK, res.Code)
	require.NoError(t, common.Unmarshal(res.Body.Bytes(), &summary))
	assert.EqualValues(t, 150, summary.Data.ConsumedCents)
	assert.EqualValues(t, 150, summary.Data.AvailableCents)
	fields["amount_cents"] = "150"
	body, typ = invoiceHTTPForm(t, fields, support)
	response := send("POST", "/self", owner, typ, body)
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	var created struct{ Data model.InvoiceApplication }
	require.NoError(t, common.Unmarshal(response.Body.Bytes(), &created))
	require.Equal(t, ownerID, created.Data.UserID)
	require.Len(t, created.Data.Attachments, 1)
	expectNotice(t, "i-root@example.com", "/invoice-management")
	// A policy change is enforced on the next POST even when the client has
	// a previous summary. The existing application and private receipt remain accessible.
	require.NoError(t, config.GlobalConfig.LoadFromDB(map[string]string{minimumKey: "1.11"}))
	require.Equal(t, 200, adjust(150).Code)
	body, typ = invoiceHTTPForm(t, fields)
	blocked := send("POST", "/self", owner, typ, body)
	require.Equal(t, http.StatusConflict, blocked.Code, blocked.Body.String())
	assert.Contains(t, blocked.Body.String(), "The total eligible top-up amount is below the invoice minimum")
	id := created.Data.ID
	fileID := created.Data.Attachments[0].ID
	personal := fmt.Sprintf("/self/%d/files/%d", id, fileID)
	assert.NotContains(t, send("GET", fmt.Sprintf("/self?user_id=%d", ownerID), other, "", nil).Body.String(), fields["details"])
	for _, tc := range []struct {
		key, path string
		want      int
	}{
		{owner, personal, 200}, {other, personal, 404}, {owner, fmt.Sprintf("/self/%d/files/%d", id+1, fileID), 404},
		{finance, fmt.Sprintf("/admin/%d/files/%d", id, fileID), 200},
	} {
		r := send("GET", tc.path, tc.key, "", nil)
		require.Equal(t, tc.want, r.Code, r.Body.String())
		if tc.want == 200 {
			assert.Equal(t, picture.Bytes(), r.Body.Bytes())
			assert.Contains(t, r.Header().Get("Cache-Control"), "no-store")
			assert.Equal(t, "nosniff", r.Header().Get("X-Content-Type-Options"))
			disposition, _, err := mime.ParseMediaType(r.Header().Get("Content-Disposition"))
			require.NoError(t, err)
			assert.Equal(t, "attachment", disposition)
		}
	}
	statusPath := fmt.Sprintf("/admin/%d/status", id)
	mismatched, mismatchedType := invoiceHTTPForm(t, fields, invoiceTestUpload{field: "files", name: "sample.html", data: picture.Bytes()})
	assert.Equal(t, 400, send("POST", "/self", owner, mismatchedType, mismatched).Code)
	pdf := []byte("%PDF-1.7\n1 0 obj <<>> endobj\n%%EOF\n")
	for _, tc := range []struct {
		name, status, note string
		file               []byte
		want               int
	}{
		{"cannot issue without receipt", "issued", "", nil, 400},
		{"requires rejection note", "rejected", "", nil, 400},
		{"arbitrary file rejected despite filename", "issued", "", []byte("not a pdf"), 400},
		{"too large", "issued", "", make([]byte, (8<<20)+1), 400},
		{"successful review", "processing", "", nil, 200},
		{"issued receipt", "issued", "Signed by finance", pdf, 200},
		{"finished application cannot change", "rejected", "try again", nil, 409},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var uploads []invoiceTestUpload
			if tc.file != nil {
				uploads = []invoiceTestUpload{{field: "receipt", name: "invoice.pdf", data: tc.file}}
			}
			body, typ := invoiceHTTPForm(t, map[string]string{"status": tc.status, "note": tc.note}, uploads...)
			res := send("POST", statusPath, finance, typ, body)
			require.Equal(t, tc.want, res.Code, res.Body.String())
			if tc.status == "issued" && tc.want == 200 {
				expectNotice(t, "i-owner@example.com", "/invoices")
				var reviewed struct{ Data model.InvoiceApplication }
				require.NoError(t, common.Unmarshal(res.Body.Bytes(), &reviewed))
				require.Len(t, reviewed.Data.Attachments, 2)
				f := reviewed.Data.Attachments[1]
				assert.Equal(t, "receipt", f.Kind)
				assert.Equal(t, "invoice.pdf", f.Name)
				res = send("GET", fmt.Sprintf("/self/%d/files/%d", id, f.ID), owner, "", nil)
				require.Equal(t, 200, res.Code)
				assert.Equal(t, pdf, res.Body.Bytes())
				assert.Equal(t, "application/pdf", res.Header().Get("Content-Type"))
			}
		})
	}
	suffix, err := common.GenerateRandomCharsKey(43)
	require.NoError(t, err)
	raw := model.AccessTokenPrefix + suffix
	readOnly := model.UserAccessToken{Name: "finance-export", TokenHash: model.AccessTokenFingerprint(raw), TokenHint: model.AccessTokenHint(raw)}
	require.NoError(t, readOnly.SetScopes([]string{service.AccessTokenScopeOf(authz.InvoiceRead)}))
	require.NoError(t, model.CreateUserAccessToken(rootID, &readOnly, service.AccessTokenMaxPerUser))
	assert.Equal(t, 200, send("GET", "/admin", raw, "", nil).Code)
	assert.Equal(t, 403, send("POST", statusPath, raw, "", nil).Code)
	assert.Equal(t, 403, send("GET", "/self", raw, "", nil).Code)

	t.Run("fee quote, confirmation and refund log", func(t *testing.T) {
		require.NoError(t, model.LOG_DB.AutoMigrate(&model.Log{}))
		require.NoError(t, config.GlobalConfig.LoadFromDB(map[string]string{
			minimumKey: "0", operation_setting.InvoiceRateOptionKey: "4",
			operation_setting.InvoicePolicyOptionKey: `{"agreement_enabled":true,"agreement":"Original terms","fee_enabled":true,"fees":{"lower_cents":200,"upper_cents":500,"first_fee_cents":41,"second_fee_cents":75,"rate_bps":100}}`,
		}))
		quote := send("GET", "/summary", owner, "", nil)
		require.Equal(t, http.StatusOK, quote.Code)
		require.NoError(t, common.Unmarshal(quote.Body.Bytes(), &summary))
		terms := summary.Data.Terms
		require.NotNil(t, terms)
		require.NotNil(t, terms.MaxFeeCents)
		// The user has 10 units left. 41 cents rounds to 10 units, 42 to 11.
		assert.EqualValues(t, 41, *terms.MaxFeeCents)
		staff := send("GET", "/admin/summary?user_id="+strconv.Itoa(ownerID), finance, "", nil)
		require.Equal(t, http.StatusOK, staff.Code)
		assert.NotContains(t, staff.Body.String(), "max_fee_cents")
		fields["submission_id"], fields["terms_revision"] = terms.SubmissionID, terms.Revision
		fields["fee_cents"] = "41"
		body, typ := invoiceHTTPForm(t, fields)
		assert.Equal(t, http.StatusBadRequest, send("POST", "/self", owner, typ, body).Code)
		fields["confirmation"] = terms.ConfirmationText
		fields["fee_cents"] = "0"
		body, typ = invoiceHTTPForm(t, fields)
		assert.Equal(t, http.StatusConflict, send("POST", "/self", owner, typ, body).Code)
		fields["fee_cents"] = "41"
		body, typ = invoiceHTTPForm(t, fields)
		result := send("POST", "/self", owner, typ, body)
		require.Equal(t, http.StatusOK, result.Code, result.Body.String())
		var item struct{ Data model.InvoiceApplication }
		require.NoError(t, common.Unmarshal(result.Body.Bytes(), &item))
		assert.Equal(t, 10, item.Data.FeeQuota)
		assert.Equal(t, "Original terms", item.Data.AcceptedAgreement)
		expectNotice(t, "i-root@example.com", "/invoice-management")
		path := fmt.Sprintf("/admin/%d/status", item.Data.ID)
		for _, status := range []int{http.StatusOK, http.StatusConflict} {
			body, typ = invoiceHTTPForm(t, map[string]string{"status": "rejected", "note": "Missing tax ID"})
			assert.Equal(t, status, send("POST", path, finance, typ, body).Code)
		}
		expectNotice(t, "i-owner@example.com", "/invoices")
		var entries []model.Log
		require.NoError(t, model.LOG_DB.Where("user_id = ? AND type = ?", ownerID, model.LogTypeSystem).Order("id").Find(&entries).Error)
		require.Len(t, entries, 2)
		assert.Contains(t, entries[0].Content, "Charged ¥0.41")
		assert.Contains(t, entries[1].Content, "Refunded ¥0.41")
		for _, entry := range entries {
			assert.NotContains(t, entry.Other, fields["details"])
			assert.NotContains(t, entry.Other, "Original terms")
		}
	})
}
