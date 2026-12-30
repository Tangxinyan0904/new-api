package controller

import (
	"bytes"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/setting/config"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

const (
	ticketOwnerID = 501
	ticketOtherID = 502
	ticketStaffID = 1
)

var (
	ticketPNG  = append([]byte("\x89PNG\r\n\x1a\n"), bytes.Repeat([]byte{0}, 32)...)
	ticketJPEG = append([]byte("\xff\xd8\xff\xe0"), bytes.Repeat([]byte{0}, 32)...)
	ticketSVG  = []byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`)
)

type ticketResponse struct {
	Success    bool            `json:"success"`
	Message    string          `json:"message"`
	MessageKey string          `json:"message_key"`
	Data       json.RawMessage `json:"data"`
}

func setupTicketControllerTestDB(t *testing.T) *gorm.DB {
	t.Helper()
	db := setupModelListControllerTestDB(t)
	require.NoError(t, db.AutoMigrate(&model.Ticket{}, &model.TicketMessage{}, &model.TicketAttachment{}, &model.TicketLog{}, &model.TicketBan{}, &model.Log{}, &model.AuditLog{}, &model.TopUp{}, &model.Redemption{}))
	require.NoError(t, db.AutoMigrate(&model.ActivityRewardAccount{}, &model.AffiliateRebateRateChange{}, &model.AffiliateTransferRequest{}, &model.TicketRefund{}, &model.TicketRefundPart{}))
	require.NoError(t, db.Create(&[]model.User{
		{Id: ticketStaffID, Username: "root", AffCode: "ticket-aff-root", Role: common.RoleRootUser, Status: common.UserStatusEnabled},
		{Id: ticketOwnerID, Username: "owner", AffCode: "ticket-aff-owner", Role: common.RoleCommonUser, Status: common.UserStatusEnabled},
		{Id: ticketOtherID, Username: "other", AffCode: "ticket-aff-other", Role: common.RoleCommonUser, Status: common.UserStatusEnabled},
	}).Error)
	return db
}

// callTicketHandler runs handler with a multipart form (fields and images) or
// a JSON body (jsonBody) as user id, with that user's stored role.
func callTicketHandler(t *testing.T, handler gin.HandlerFunc, method, target string, userID int, params gin.Params, fields map[string]string, images [][]byte, jsonBody string) ticketResponse {
	t.Helper()
	var body bytes.Buffer
	contentType := "application/json"
	if jsonBody != "" {
		body.WriteString(jsonBody)
	} else if fields != nil || images != nil {
		writer := multipart.NewWriter(&body)
		for name, value := range fields {
			require.NoError(t, writer.WriteField(name, value))
		}
		for i, image := range images {
			part, err := writer.CreateFormFile("images", "image"+strconv.Itoa(i)+".png")
			require.NoError(t, err)
			_, err = part.Write(image)
			require.NoError(t, err)
		}
		require.NoError(t, writer.Close())
		contentType = writer.FormDataContentType()
	}
	recorder := httptest.NewRecorder()
	ctx, _ := gin.CreateTestContext(recorder)
	ctx.Request = httptest.NewRequest(method, target, &body)
	ctx.Request.Header.Set("Content-Type", contentType)
	ctx.Params = params
	var caller model.User
	require.NoError(t, model.DB.Select("role").First(&caller, userID).Error)
	ctx.Set("id", userID)
	ctx.Set("username", "user"+strconv.Itoa(userID))
	ctx.Set("role", caller.Role)
	handler(ctx)

	var response ticketResponse
	if strings.HasPrefix(recorder.Header().Get("Content-Type"), "application/json") {
		require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
	} else {
		response.Success = recorder.Code == http.StatusOK
		response.Data = recorder.Body.Bytes()
	}
	return response
}

func createTestTicket(t *testing.T, userID int, images [][]byte) model.Ticket {
	t.Helper()
	response := callTicketHandler(t, CreateTicket, http.MethodPost, "/api/ticket/", userID, nil, map[string]string{
		"subject":  "Cannot  call\nthe API",
		"category": model.TicketCategoryAPI,
		"content":  "Requests fail with 401.",
	}, images, "")
	require.True(t, response.Success, response.Message)
	var ticket model.Ticket
	require.NoError(t, common.Unmarshal(response.Data, &ticket))
	return ticket
}

// createRefundTestTicket opens a refund ticket for the owner with the required
// payment QR code image.
func createRefundTestTicket(t *testing.T) model.Ticket {
	t.Helper()
	response := callTicketHandler(t, CreateTicket, http.MethodPost, "/api/ticket/", ticketOwnerID, nil, map[string]string{
		"subject": "Please refund", "category": model.TicketCategoryRefund, "content": "I no longer need the balance.",
	}, [][]byte{ticketPNG}, "")
	require.True(t, response.Success, response.Message)
	var ticket model.Ticket
	require.NoError(t, common.Unmarshal(response.Data, &ticket))
	return ticket
}

func idParam(id int) gin.Params {
	return gin.Params{{Key: "id", Value: strconv.Itoa(id)}}
}

// setTicketDailyLimit sets the daily ticket limit for one test.
func setTicketDailyLimit(t *testing.T, limit int) {
	t.Helper()
	ticketSetting := config.GlobalConfig.Get("ticket_setting")
	previous := operation_setting.GetTicketDailyLimit()
	t.Cleanup(func() {
		require.NoError(t, config.UpdateConfigFromMap(ticketSetting, map[string]string{"daily_limit": strconv.Itoa(previous)}))
	})
	require.NoError(t, config.UpdateConfigFromMap(ticketSetting, map[string]string{"daily_limit": strconv.Itoa(limit)}))
}

func TestCreateTicketValidatesImagesByContent(t *testing.T) {
	tests := []struct {
		name       string
		images     [][]byte
		messageKey string
	}{
		{name: "png and jpeg are stored", images: [][]byte{ticketPNG, ticketJPEG}},
		{name: "svg sent as png is rejected", images: [][]byte{ticketSVG}, messageKey: "Only PNG, JPEG, and WebP images are supported"},
		{name: "more than three images are rejected", images: [][]byte{ticketPNG, ticketPNG, ticketPNG, ticketPNG}, messageKey: "You can attach at most {{max}} images"},
		{name: "image over 2 MB is rejected", images: [][]byte{append(bytes.Clone(ticketPNG), make([]byte, model.TicketMaxImageBytes)...)}, messageKey: "Each image must be {{max}} MB or smaller"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			db := setupTicketControllerTestDB(t)
			response := callTicketHandler(t, CreateTicket, http.MethodPost, "/api/ticket/", ticketOwnerID, nil, map[string]string{
				"subject":  "Screenshot",
				"category": model.TicketCategoryOther,
				"content":  "See attached.",
			}, tt.images, "")

			var attachments []model.TicketAttachment
			require.NoError(t, db.Find(&attachments).Error)
			if tt.messageKey != "" {
				assert.False(t, response.Success)
				assert.Equal(t, tt.messageKey, response.MessageKey)
				assert.Empty(t, attachments)
				return
			}
			require.True(t, response.Success, response.Message)
			require.Len(t, attachments, 2)
			assert.Equal(t, "image/png", attachments[0].MimeType)
			assert.Equal(t, "image/jpeg", attachments[1].MimeType)
			assert.Equal(t, ticketPNG, attachments[0].Data)
		})
	}
}

func TestCreateTicketNormalizesSubjectAndValidatesFields(t *testing.T) {
	setupTicketControllerTestDB(t)
	ticket := createTestTicket(t, ticketOwnerID, nil)
	assert.Equal(t, "Cannot call the API", ticket.Subject)
	assert.Equal(t, model.TicketStatusOpen, ticket.Status)
	assert.Equal(t, model.TicketPriorityNormal, ticket.Priority)

	tests := []struct {
		name       string
		fields     map[string]string
		messageKey string
	}{
		{name: "blank subject", fields: map[string]string{"subject": " \n ", "category": "api", "content": "x"}, messageKey: "Ticket subject is required"},
		{name: "long subject", fields: map[string]string{"subject": strings.Repeat("字", model.TicketSubjectMaxRunes+1), "category": "api", "content": "x"}, messageKey: "Ticket subject must be at most {{max}} characters"},
		{name: "unknown category", fields: map[string]string{"subject": "s", "category": "sales", "content": "x"}, messageKey: "Invalid ticket category"},
		{name: "blank content", fields: map[string]string{"subject": "s", "category": "api", "content": "  "}, messageKey: "Ticket content is required"},
		{name: "long content", fields: map[string]string{"subject": "s", "category": "api", "content": strings.Repeat("a", model.TicketContentMaxRunes+1)}, messageKey: "Ticket content must be at most {{max}} characters"},
		{name: "refund without a payment QR code", fields: map[string]string{"subject": "s", "category": "refund", "content": "x"}, messageKey: "Refund tickets need an image of your payment QR code"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			response := callTicketHandler(t, CreateTicket, http.MethodPost, "/api/ticket/", ticketOwnerID, nil, tt.fields, nil, "")
			assert.False(t, response.Success)
			assert.Equal(t, tt.messageKey, response.MessageKey)
		})
	}
}

func TestCreateTicketEnforcesOpenTicketLimit(t *testing.T) {
	setupTicketControllerTestDB(t)
	setTicketDailyLimit(t, 0)
	var first model.Ticket
	for i := range model.TicketMaxOpenPerUser {
		ticket := createTestTicket(t, ticketOwnerID, nil)
		if i == 0 {
			first = ticket
		}
	}

	response := callTicketHandler(t, CreateTicket, http.MethodPost, "/api/ticket/", ticketOwnerID, nil, map[string]string{
		"subject": "One more", "category": "other", "content": "x",
	}, nil, "")
	assert.False(t, response.Success)
	assert.Equal(t, model.ErrTicketOpenLimit.Key, response.MessageKey)

	closeResponse := callTicketHandler(t, CloseSelfTicket, http.MethodPost, "/", ticketOwnerID, idParam(first.Id), nil, nil, "")
	require.True(t, closeResponse.Success, closeResponse.Message)
	createTestTicket(t, ticketOwnerID, nil)
}

func TestCreateTicketEnforcesDailyLimitIncludingClosedTickets(t *testing.T) {
	db := setupTicketControllerTestDB(t)
	setTicketDailyLimit(t, 2)
	first := createTestTicket(t, ticketOwnerID, nil)
	second := createTestTicket(t, ticketOwnerID, nil)
	for _, ticket := range []model.Ticket{first, second} {
		closeResponse := callTicketHandler(t, CloseSelfTicket, http.MethodPost, "/", ticketOwnerID, idParam(ticket.Id), nil, nil, "")
		require.True(t, closeResponse.Success, closeResponse.Message)
	}

	newTicket := map[string]string{"subject": "Again", "category": "other", "content": "x"}
	response := callTicketHandler(t, CreateTicket, http.MethodPost, "/api/ticket/", ticketOwnerID, nil, newTicket, nil, "")
	assert.False(t, response.Success)
	assert.Equal(t, "You can open at most {{max}} tickets in 24 hours. Please try again later.", response.MessageKey)
	createTestTicket(t, ticketOtherID, nil)

	dayAgo := common.GetTimestamp() - model.TicketDailyWindowSeconds
	require.NoError(t, db.Model(&model.Ticket{}).Where("id = ?", first.Id).Update("created_at", dayAgo).Error)
	createTestTicket(t, ticketOwnerID, nil)
}

func TestBlockedOwnerCannotOpenOrReplyToTickets(t *testing.T) {
	setupTicketControllerTestDB(t)
	ticket := createTestTicket(t, ticketOwnerID, nil)
	setBan := func(body string) ticketResponse {
		return callTicketHandler(t, SetTicketOwnerBan, http.MethodPut, "/", ticketStaffID, idParam(ticket.Id), nil, nil, body)
	}
	staffView := func() model.TicketDetail {
		response := callTicketHandler(t, GetTicket, http.MethodGet, "/", ticketStaffID, idParam(ticket.Id), nil, nil, "")
		require.True(t, response.Success, response.Message)
		var view model.TicketDetail
		require.NoError(t, common.Unmarshal(response.Data, &view))
		return view
	}
	reply := func() ticketResponse {
		return callTicketHandler(t, ReplySelfTicket, http.MethodPost, "/", ticketOwnerID, idParam(ticket.Id), map[string]string{"content": "Any news?"}, nil, "")
	}

	assert.False(t, setBan(`{}`).Success, "banned is required")
	missing := callTicketHandler(t, SetTicketOwnerBan, http.MethodPut, "/", ticketStaffID, idParam(ticket.Id+100), nil, nil, `{"banned":true}`)
	assert.Equal(t, model.ErrTicketNotFound.Key, missing.MessageKey)

	for range 2 {
		response := setBan(`{"banned":true}`)
		require.True(t, response.Success, response.Message)
	}
	assert.True(t, staffView().OwnerBanned)
	created := callTicketHandler(t, CreateTicket, http.MethodPost, "/api/ticket/", ticketOwnerID, nil, map[string]string{"subject": "Hi", "category": "other", "content": "x"}, nil, "")
	assert.Equal(t, model.ErrTicketBanned.Key, created.MessageKey)
	assert.Equal(t, model.ErrTicketBanned.Key, reply().MessageKey)
	createTestTicket(t, ticketOtherID, nil)

	response := setBan(`{"banned":false}`)
	require.True(t, response.Success, response.Message)
	assert.False(t, staffView().OwnerBanned)
	replied := reply()
	assert.True(t, replied.Success, replied.Message)
	createTestTicket(t, ticketOwnerID, nil)
}

func TestTicketsAreHiddenFromOtherUsers(t *testing.T) {
	setupTicketControllerTestDB(t)
	ticket := createTestTicket(t, ticketOwnerID, [][]byte{ticketPNG})
	detail := callTicketHandler(t, GetSelfTicket, http.MethodGet, "/", ticketOwnerID, idParam(ticket.Id), nil, nil, "")
	require.True(t, detail.Success)
	var view model.TicketDetail
	require.NoError(t, common.Unmarshal(detail.Data, &view))
	attachmentID := view.Messages[0].Attachments[0].Id

	for name, handler := range map[string]gin.HandlerFunc{"detail": GetSelfTicket, "reply": ReplySelfTicket, "close": CloseSelfTicket} {
		t.Run(name, func(t *testing.T) {
			response := callTicketHandler(t, handler, http.MethodPost, "/", ticketOtherID, idParam(ticket.Id), map[string]string{"content": "hi"}, nil, "")
			assert.False(t, response.Success)
			assert.Equal(t, model.ErrTicketNotFound.Key, response.MessageKey)
		})
	}

	recorder := httptest.NewRecorder()
	ctx, _ := gin.CreateTestContext(recorder)
	ctx.Request = httptest.NewRequest(http.MethodGet, "/", nil)
	ctx.Params = idParam(attachmentID)
	ctx.Set("id", ticketOtherID)
	GetSelfTicketAttachment(ctx)
	assert.Equal(t, http.StatusNotFound, recorder.Code)

	owner := callTicketHandler(t, GetSelfTicketAttachment, http.MethodGet, "/", ticketOwnerID, idParam(attachmentID), nil, nil, "")
	require.True(t, owner.Success)
	assert.Equal(t, ticketPNG, []byte(owner.Data))
}

func TestTicketReplyLifecycleTracksStatusAndUnread(t *testing.T) {
	setupTicketControllerTestDB(t)
	ticket := createTestTicket(t, ticketOwnerID, nil)

	staffReply := callTicketHandler(t, ReplyTicket, http.MethodPost, "/", ticketStaffID, idParam(ticket.Id), map[string]string{"content": "Please check your key."}, nil, "")
	require.True(t, staffReply.Success, staffReply.Message)
	var afterStaff model.Ticket
	require.NoError(t, common.Unmarshal(staffReply.Data, &afterStaff))
	assert.Equal(t, model.TicketStatusWaitingUser, afterStaff.Status)
	assert.True(t, afterStaff.UserUnread)

	unread := callTicketHandler(t, GetSelfTicketUnreadCount, http.MethodGet, "/", ticketOwnerID, nil, nil, nil, "")
	assert.JSONEq(t, `{"unread":1}`, string(unread.Data))

	detail := callTicketHandler(t, GetSelfTicket, http.MethodGet, "/", ticketOwnerID, idParam(ticket.Id), nil, nil, "")
	var view model.TicketDetail
	require.NoError(t, common.Unmarshal(detail.Data, &view))
	require.Len(t, view.Messages, 2)
	assert.True(t, view.Messages[1].IsStaff)
	assert.Empty(t, view.Messages[1].AuthorName, "users must not see staff account names")
	unread = callTicketHandler(t, GetSelfTicketUnreadCount, http.MethodGet, "/", ticketOwnerID, nil, nil, nil, "")
	assert.JSONEq(t, `{"unread":0}`, string(unread.Data))

	userReply := callTicketHandler(t, ReplySelfTicket, http.MethodPost, "/", ticketOwnerID, idParam(ticket.Id), map[string]string{"content": "Still failing."}, nil, "")
	require.True(t, userReply.Success, userReply.Message)
	var afterUser model.Ticket
	require.NoError(t, common.Unmarshal(userReply.Data, &afterUser))
	assert.Equal(t, model.TicketStatusOpen, afterUser.Status)

	closing := callTicketHandler(t, ReplyTicket, http.MethodPost, "/", ticketStaffID, idParam(ticket.Id), map[string]string{"content": "Fixed.", "status": model.TicketStatusClosed}, nil, "")
	require.True(t, closing.Success, closing.Message)
	var closed model.Ticket
	require.NoError(t, common.Unmarshal(closing.Data, &closed))
	assert.Equal(t, model.TicketStatusClosed, closed.Status)
	assert.Equal(t, model.TicketClosedByStaff, closed.ClosedBy)

	rejected := callTicketHandler(t, ReplySelfTicket, http.MethodPost, "/", ticketOwnerID, idParam(ticket.Id), map[string]string{"content": "Thanks"}, nil, "")
	assert.False(t, rejected.Success)
	assert.Equal(t, model.ErrTicketClosed.Key, rejected.MessageKey)

	staffDetail := callTicketHandler(t, GetTicket, http.MethodGet, "/", ticketStaffID, idParam(ticket.Id), nil, nil, "")
	var staffView model.TicketDetail
	require.NoError(t, common.Unmarshal(staffDetail.Data, &staffView))
	assert.Equal(t, "owner", staffView.Username)
	assert.Equal(t, "root", staffView.Messages[1].AuthorName)
}

func TestUpdateTicketValidatesStatusAndPriority(t *testing.T) {
	setupTicketControllerTestDB(t)
	ticket := createTestTicket(t, ticketOwnerID, nil)

	updated := callTicketHandler(t, UpdateTicket, http.MethodPut, "/", ticketStaffID, idParam(ticket.Id), nil, nil, `{"priority":4,"status":"processing"}`)
	require.True(t, updated.Success, updated.Message)
	var view model.Ticket
	require.NoError(t, common.Unmarshal(updated.Data, &view))
	assert.Equal(t, model.TicketPriorityUrgent, view.Priority)
	assert.Equal(t, model.TicketStatusProcessing, view.Status)

	for body, key := range map[string]string{
		`{"priority":5}`:      model.ErrTicketPriority.Key,
		`{"status":"solved"}`: model.ErrTicketStatus.Key,
	} {
		response := callTicketHandler(t, UpdateTicket, http.MethodPut, "/", ticketStaffID, idParam(ticket.Id), nil, nil, body)
		assert.False(t, response.Success, body)
		assert.Equal(t, key, response.MessageKey, body)
	}
}

func TestListTicketsOmitsAttachmentDataAndFilters(t *testing.T) {
	setupTicketControllerTestDB(t)
	createTestTicket(t, ticketOwnerID, [][]byte{ticketPNG})
	other := createTestTicket(t, ticketOtherID, nil)
	callTicketHandler(t, UpdateTicket, http.MethodPut, "/", ticketStaffID, idParam(other.Id), nil, nil, `{"priority":3}`)

	response := callTicketHandler(t, ListTickets, http.MethodGet, "/api/ticket/admin?p=1&page_size=10&priority=3", ticketStaffID, nil, nil, nil, "")
	require.True(t, response.Success, response.Message)
	var page struct {
		Total int                    `json:"total"`
		Items []model.TicketListItem `json:"items"`
	}
	require.NoError(t, common.Unmarshal(response.Data, &page))
	require.Equal(t, 1, page.Total)
	assert.Equal(t, other.Id, page.Items[0].Id)
	assert.Equal(t, "other", page.Items[0].Username)

	byUser := callTicketHandler(t, ListTickets, http.MethodGet, "/api/ticket/admin?keyword=owner", ticketStaffID, nil, nil, nil, "")
	require.NoError(t, common.Unmarshal(byUser.Data, &page))
	require.Equal(t, 1, page.Total)
	assert.Equal(t, ticketOwnerID, page.Items[0].UserId)
	assert.NotContains(t, string(byUser.Data), `"data"`)
}

func TestCloseStaleWaitingTicketsOnlyClosesExpiredWaitingTickets(t *testing.T) {
	db := setupTicketControllerTestDB(t)
	now := common.GetTimestamp()
	cutoff := now - model.TicketAutoCloseSeconds
	tickets := []model.Ticket{
		{Id: 1, UserId: ticketOwnerID, Subject: "stale", Status: model.TicketStatusWaitingUser, LastReplyAt: cutoff - 1},
		{Id: 2, UserId: ticketOwnerID, Subject: "recent", Status: model.TicketStatusWaitingUser, LastReplyAt: cutoff + 60},
		{Id: 3, UserId: ticketOwnerID, Subject: "awaiting staff", Status: model.TicketStatusOpen, LastReplyAt: cutoff - 1},
	}
	require.NoError(t, db.Create(&tickets).Error)

	stale, err := model.HasStaleWaitingTickets(cutoff)
	require.NoError(t, err)
	assert.True(t, stale)
	closed, err := model.CloseStaleWaitingTickets(cutoff, now)
	require.NoError(t, err)
	assert.Equal(t, int64(1), closed)

	var stored []model.Ticket
	require.NoError(t, db.Order("id").Find(&stored).Error)
	assert.Equal(t, model.TicketStatusClosed, stored[0].Status)
	assert.Equal(t, model.TicketClosedByAuto, stored[0].ClosedBy)
	assert.Equal(t, model.TicketStatusWaitingUser, stored[1].Status)
	assert.Equal(t, model.TicketStatusOpen, stored[2].Status)

	stale, err = model.HasStaleWaitingTickets(cutoff)
	require.NoError(t, err)
	assert.False(t, stale)
}

func TestApiTicketsAttachTheOwnersCallLogs(t *testing.T) {
	db := setupTicketControllerTestDB(t)
	require.NoError(t, db.Create(&[]model.Log{
		{Id: 1, UserId: ticketOwnerID, Type: model.LogTypeConsume, ModelName: "gpt-4o", Quota: 120, PromptTokens: 30, ChannelId: 7, RequestId: "req-1", CreatedAt: 1_790_000_000},
		{Id: 2, UserId: ticketOwnerID, Type: model.LogTypeError, ModelName: "gpt-4o", Content: "upstream timeout", ChannelId: 7, RequestId: "req-2", CreatedAt: 1_790_000_100},
		{Id: 3, UserId: ticketOwnerID, Type: model.LogTypeTopup, Quota: 5000, CreatedAt: 1_790_000_200},
		{Id: 4, UserId: ticketOtherID, Type: model.LogTypeConsume, ModelName: "gpt-4o", CreatedAt: 1_790_000_300},
	}).Error)

	candidates := callTicketHandler(t, ListSelfTicketLogs, http.MethodGet, "/api/ticket/logs?p=1&page_size=10", ticketOwnerID, nil, nil, nil, "")
	require.True(t, candidates.Success, candidates.Message)
	var page struct {
		Total int               `json:"total"`
		Items []model.TicketLog `json:"items"`
	}
	require.NoError(t, common.Unmarshal(candidates.Data, &page))
	assert.Equal(t, 2, page.Total, "only the owner's consumed and failed requests")
	require.Len(t, page.Items, 2)
	assert.Equal(t, []int{2, 1}, []int{page.Items[0].LogId, page.Items[1].LogId})
	assert.Zero(t, page.Items[0].ChannelId, "users never see the channel")

	fields := func(category, logIds string) map[string]string {
		return map[string]string{"subject": "Slow requests", "category": category, "content": "See attached logs.", "log_ids": logIds}
	}
	for name, test := range map[string]struct{ category, logIds, key string }{
		"a log of another user": {model.TicketCategoryAPI, "1,4", model.ErrTicketLogNotFound.Key},
		"a top-up log":          {model.TicketCategoryAPI, "3", model.ErrTicketLogNotFound.Key},
		"too many logs":         {model.TicketCategoryAPI, "1,2,5,6,7,8", model.ErrTicketLogLimit.Key},
		"a non-API ticket":      {model.TicketCategoryBilling, "1", model.ErrTicketLogCategory.Key},
		"a malformed log id":    {model.TicketCategoryAPI, "1,abc", "Invalid parameters"},
	} {
		t.Run(name, func(t *testing.T) {
			response := callTicketHandler(t, CreateTicket, http.MethodPost, "/api/ticket/", ticketOwnerID, nil, fields(test.category, test.logIds), nil, "")
			assert.False(t, response.Success)
			assert.Equal(t, test.key, response.MessageKey)
		})
	}

	created := callTicketHandler(t, CreateTicket, http.MethodPost, "/api/ticket/", ticketOwnerID, nil, fields(model.TicketCategoryAPI, "1, 2,1"), nil, "")
	require.True(t, created.Success, created.Message)
	var ticket model.Ticket
	require.NoError(t, common.Unmarshal(created.Data, &ticket))

	var userView model.TicketDetail
	userDetail := callTicketHandler(t, GetSelfTicket, http.MethodGet, "/", ticketOwnerID, idParam(ticket.Id), nil, nil, "")
	require.NoError(t, common.Unmarshal(userDetail.Data, &userView))
	require.Len(t, userView.Logs, 2, "a repeated id is attached once")
	assert.Equal(t, "upstream timeout", userView.Logs[0].Content)
	assert.Equal(t, "req-1", userView.Logs[1].RequestId)
	assert.Equal(t, 120, userView.Logs[1].Quota)
	assert.Zero(t, userView.Logs[1].ChannelId)

	// The copy survives the original log being cleaned up.
	require.NoError(t, db.Delete(&model.Log{}, 1).Error)
	var staffView model.TicketDetail
	staffDetail := callTicketHandler(t, GetTicket, http.MethodGet, "/", ticketStaffID, idParam(ticket.Id), nil, nil, "")
	require.NoError(t, common.Unmarshal(staffDetail.Data, &staffView))
	require.Len(t, staffView.Logs, 2)
	assert.Equal(t, 7, staffView.Logs[1].ChannelId)
	assert.Equal(t, "req-1", staffView.Logs[1].RequestId)
}

func TestTicketRefundInfoSumsPaymentsAndRecentUsage(t *testing.T) {
	db := setupTicketControllerTestDB(t)
	now := common.GetTimestamp()
	todayStart := now - 3600
	weekStart := todayStart - 6*24*3600
	require.NoError(t, db.Model(&model.User{}).Where("id = ?", ticketOwnerID).Update("quota", 1234).Error)
	require.NoError(t, db.Create(&[]model.TopUp{
		{UserId: ticketOwnerID, FractionalUnits: new(1.5), Money: 7.25, TradeNo: "fraction", PaymentProvider: model.PaymentProviderEpay, Status: common.TopUpStatusSuccess, CompleteTime: now - 90},
		{UserId: ticketOwnerID, Amount: 0, Money: 1.25, CheckoutMoney: new(8.50), TradeNo: "stripe", PaymentProvider: model.PaymentProviderStripe, PaymentMethod: model.PaymentMethodStripe, Status: common.TopUpStatusSuccess, CompleteTime: now - 80},
		{UserId: ticketOwnerID, Amount: 5, Money: 10, TradeNo: "t1", PaymentMethod: "alipay", Status: common.TopUpStatusSuccess, CompleteTime: now - 200},
		{UserId: ticketOwnerID, Amount: 10, Money: 20.5, TradeNo: "t2", PaymentMethod: "wxpay", Status: common.TopUpStatusSuccess, CompleteTime: now - 100},
		{UserId: ticketOwnerID, Amount: 50, Money: 100, TradeNo: "t3", PaymentMethod: "alipay", Status: common.TopUpStatusPending},
		{UserId: ticketOtherID, Amount: 70, Money: 140, TradeNo: "t4", PaymentMethod: "alipay", Status: common.TopUpStatusSuccess, CompleteTime: now},
	}).Error)
	require.NoError(t, db.Create(&[]model.Redemption{
		{Key: "redeemed-code-a", Name: "a", Quota: 500, Status: common.RedemptionCodeStatusUsed, UsedUserId: ticketOwnerID},
		{Key: "redeemed-code-b", Name: "b", Quota: 300, Status: common.RedemptionCodeStatusUsed, UsedUserId: ticketOwnerID},
		{Key: "unused-code-c", Name: "c", Quota: 900, Status: common.RedemptionCodeStatusEnabled},
	}).Error)
	// A deleted code was still redeemed.
	require.NoError(t, db.Where("name = ?", "b").Delete(&model.Redemption{}).Error)
	require.NoError(t, db.Create(&[]model.Log{
		{UserId: ticketOwnerID, Type: model.LogTypeConsume, Quota: 100, CreatedAt: now - 60},
		{UserId: ticketOwnerID, Type: model.LogTypeRefund, Quota: 30, CreatedAt: now - 30},
		{UserId: ticketOwnerID, Type: model.LogTypeConsume, Quota: 200, CreatedAt: now - 3*24*3600},
		{UserId: ticketOwnerID, Type: model.LogTypeConsume, Quota: 999, CreatedAt: now - 10*24*3600},
		{UserId: ticketOwnerID, Type: model.LogTypeTopup, Quota: 5000, CreatedAt: now - 60},
		{UserId: ticketOtherID, Type: model.LogTypeConsume, Quota: 77, CreatedAt: now - 60},
	}).Error)

	refundTicket := createRefundTestTicket(t)
	target := "/?today_start=" + strconv.FormatInt(todayStart, 10) + "&week_start=" + strconv.FormatInt(weekStart, 10)

	response := callTicketHandler(t, GetTicketRefundInfo, http.MethodGet, target, ticketStaffID, idParam(refundTicket.Id), nil, nil, "")
	require.True(t, response.Success, response.Message)
	var info model.TicketRefundInfo
	require.NoError(t, common.Unmarshal(response.Data, &info))
	assert.Equal(t, model.TicketRefundInfo{
		TicketRefundPreview: model.TicketRefundPreview{Quota: 1234},
		TopUpCount:          4,
		TopUpAmount:         17.75,
		TopUpMoney:          46.25,
		LatestTopUp:         &model.TicketRefundTopUp{PaymentMethod: "stripe", Amount: 1.25, Money: 8.50, CompleteTime: now - 80},
		RedemptionCount:     2,
		RedemptionQuota:     800,
		TodayQuota:          70,
		WeekQuota:           270,
	}, info)

	other := createTestTicket(t, ticketOwnerID, nil)
	notRefund := callTicketHandler(t, GetTicketRefundInfo, http.MethodGet, target, ticketStaffID, idParam(other.Id), nil, nil, "")
	assert.False(t, notRefund.Success)
	assert.Equal(t, "Refund details are only available for refund tickets", notRefund.MessageKey)

	badRange := callTicketHandler(t, GetTicketRefundInfo, http.MethodGet, "/?today_start=1&week_start=2", ticketStaffID, idParam(refundTicket.Id), nil, nil, "")
	assert.False(t, badRange.Success)
	assert.Equal(t, "Invalid parameters", badRange.MessageKey)
}

func setupTicketRebateDB(t *testing.T, balance int) (*gorm.DB, model.Ticket) {
	t.Helper()
	db := setupManageUserTestDB(t)
	require.NoError(t, db.AutoMigrate(&model.Ticket{}, &model.TicketMessage{}, &model.TicketLog{}, &model.TicketAttachment{}, &model.TicketBan{}, &model.Redemption{},
		&model.TopUp{}, &model.AffiliateTransferRequest{}, &model.AffiliateRebateRateChange{}, &model.ActivityRewardAccount{}, &model.TicketRefund{}, &model.TicketRefundPart{}))
	require.NoError(t, db.Create(&[]model.User{
		{Id: ticketStaffID, Username: "reviewer", AffCode: "reviewer", Role: common.RoleRootUser},
		{Id: ticketOwnerID, Username: "invitee", AffCode: "invitee", Role: common.RoleCommonUser, InviterId: ticketOtherID, Quota: balance},
		{Id: ticketOtherID, Username: "inviter", AffCode: "inviter", Role: common.RoleCommonUser, Quota: 9876},
	}).Error)
	ticket := model.Ticket{UserId: ticketOwnerID, Subject: "Refund", Category: model.TicketCategoryRefund}
	require.NoError(t, db.Create(&ticket).Error)
	require.NoError(t, db.Create(&model.AffiliateRebateRateChange{EffectiveAt: 1, Enabled: true, RateBasisPoints: 500, InviteeCapQuota: 1000, Period: 1}).Error)
	require.NoError(t, db.Create(&model.TopUp{UserId: ticketOwnerID, CreditedQuota: 30000, Status: common.TopUpStatusSuccess, TradeNo: "first", CompleteTime: 100}).Error)
	return db, ticket
}

func TestTicketRefundRebateAndNegativeBalance(t *testing.T) {
	db, ticket := setupTicketRebateDB(t, 30000)
	require.NoError(t, db.Create(&model.AffiliateTransferRequest{UserId: ticketOtherID, RechargeRebateQuota: 1000, TotalQuota: 1000, Status: model.AffiliateTransferStatusApproved, CreatedAt: 110}).Error)
	clear := func() ticketResponse {
		return callTicketHandler(t, ClearTicketOwnerQuota, http.MethodPost, "/", ticketStaffID, idParam(ticket.Id), nil, nil, "")
	}
	response := clear()
	require.True(t, response.Success, response.Message)
	balance, err := model.GetAffiliateRebateSummary(ticketOtherID)
	require.NoError(t, err)
	assert.Equal(t, -1000, balance.RechargeRebateQuota)
	assert.Zero(t, balance.TotalPendingQuota)
	var inviter model.User
	require.NoError(t, db.First(&inviter, ticketOtherID).Error)
	assert.Equal(t, 9876, inviter.Quota)
	var audit model.AuditLog
	require.NoError(t, model.LOG_DB.Where("user_id = ? AND action = ?", ticketOtherID, "affiliate.refund_reversal").First(&audit).Error)
	require.NotNil(t, audit.Other.Op)
	rawQuota, err := common.Marshal(audit.Other.Op.Params["quota"])
	require.NoError(t, err)
	assert.JSONEq(t, "1000", string(rawQuota))
	assert.NotContains(t, audit.Other.Op.Params, "target_user_id")
	var history []model.AffiliateTransferRequest
	require.NoError(t, db.Find(&history).Error)
	require.Len(t, history, 1)
	detail, err := model.GetAffiliateTransferRequestDetail(history[0].Id)
	require.NoError(t, err)
	require.Len(t, detail.RechargeSources, 1)
	assert.Equal(t, 1000, detail.RechargeSources[0].RebateQuota, "a later reversal must not rewrite a paid request")
	require.NoError(t, db.Model(&model.User{}).Where("id = ?", ticketOwnerID).Update("quota", 12000).Error)
	assert.False(t, clear().Success, "old tickets cannot clear a new balance")
	var owner model.User
	require.NoError(t, db.First(&owner, ticketOwnerID).Error)
	assert.Equal(t, 12000, owner.Quota)
	require.NoError(t, db.Create(&model.AffiliateRebateRateChange{EffectiveAt: 130, Enabled: true, RateBasisPoints: 500, InviteeCapQuota: 1000, Period: 2}).Error)
	require.NoError(t, db.Create(&model.TopUp{UserId: ticketOwnerID, CreditedQuota: 12000, Status: common.TopUpStatusSuccess, TradeNo: "second", CompleteTime: 140}).Error)
	balance, err = model.GetAffiliateRebateSummary(ticketOtherID)
	require.NoError(t, err)
	assert.Equal(t, -400, balance.RechargeRebateQuota)
	// When this inviter asks for a refund, their own negative balance
	// must be visible even in the presence of a positive activity credit.
	own := model.Ticket{UserId: ticketOtherID, Subject: "Own refund", Category: model.TicketCategoryRefund}
	require.NoError(t, db.Create(&own).Error)
	require.NoError(t, db.Create(&model.ActivityRewardAccount{UserID: ticketOtherID, WheelQuota: 800, CashbackQuota: 200}).Error)
	info, err := model.GetTicketRefundInfo(own.Id, ticketOtherID, 0, 0)
	require.NoError(t, err)
	assert.Equal(t, -400, info.RebateBalance)
	assert.Equal(t, 1000, info.ActivityQuota)
	assert.Zero(t, info.InviterRebateReversal)

	// Removing a refunded invitee also removes their payments from the
	// invitation list. A new friend's earnings must still repay debt once.
	require.NoError(t, db.Delete(&owner).Error)
	friend := model.User{Id: 503, Username: "friend", AffCode: "friend", InviterId: ticketOtherID}
	require.NoError(t, db.Create(&friend).Error)
	require.NoError(t, db.Create(&model.TopUp{UserId: friend.Id, CreditedQuota: 12000, Status: common.TopUpStatusSuccess, TradeNo: "friend", CompleteTime: 150}).Error)
	balance, err = model.GetAffiliateRebateSummary(ticketOtherID)
	require.NoError(t, err)
	assert.Equal(t, -400, balance.RechargeRebateQuota)
}

func TestTicketRefundMatchesLatestOrdersOnceAtHistoricalRates(t *testing.T) {
	db, ticket := setupTicketRebateDB(t, 13000)
	// The first payment already earned the entire 1,000 period cap. The
	// second was capped, the third earned 10%, and the last was in a pause.
	require.NoError(t, db.Create(&[]model.AffiliateRebateRateChange{
		{EffectiveAt: 120, Enabled: true, RateBasisPoints: 1000, Period: 2},
		{EffectiveAt: 140, Enabled: false, RateBasisPoints: 1000, Period: 2},
		{EffectiveAt: 160, Enabled: true, RateBasisPoints: 300, Period: 3},
	}).Error)
	require.NoError(t, db.Create(&[]model.TopUp{
		{UserId: ticketOwnerID, TradeNo: "cap", CreditedQuota: 10000, CompleteTime: 110, Status: common.TopUpStatusSuccess},
		{UserId: ticketOwnerID, TradeNo: "second-period", CreditedQuota: 5000, CompleteTime: 130, Status: common.TopUpStatusSuccess},
		{UserId: ticketOwnerID, TradeNo: "paused", CreditedQuota: 2000, CompleteTime: 150, Status: common.TopUpStatusSuccess},
		{UserId: ticketOwnerID, TradeNo: "unpaid", CreditedQuota: 13000, CompleteTime: 170, Status: common.TopUpStatusPending},
	}).Error)
	result, err := model.ClearTicketOwnerQuota(ticket.Id, ticketStaffID, common.RoleRootUser, nil)
	require.NoError(t, err)
	assert.Equal(t, 800, result.Receipt.RebateQuota) // 2,000 × 0 + 5,000 × 10% + 6,000 × 5%
	summary, err := model.GetAffiliateRebateSummary(ticketOtherID)
	require.NoError(t, err)
	assert.Equal(t, 700, summary.RechargeRebateQuota)
	for _, tc := range []struct{ clear, expected int }{{4000, 200}, {30000, 500}, {30000, 0}} {
		next := model.Ticket{UserId: ticketOwnerID, Subject: "Another refund", Category: model.TicketCategoryRefund}
		require.NoError(t, db.Create(&next).Error)
		require.NoError(t, db.Model(&model.User{}).Where("id = ?", ticketOwnerID).Update("quota", tc.clear).Error)
		result, err = model.ClearTicketOwnerQuota(next.Id, ticketStaffID, common.RoleRootUser, nil)
		require.NoError(t, err)
		assert.Equal(t, tc.expected, result.Receipt.RebateQuota)
	}
	require.NoError(t, db.Create(&model.TopUp{UserId: ticketOwnerID, TradeNo: "new-earnings", CreditedQuota: 10000, CompleteTime: 190, Status: common.TopUpStatusSuccess}).Error)
	request := model.AffiliateTransferRequest{UserId: ticketOtherID, RechargeRebateQuota: 300, TotalQuota: 300, CreatedAt: common.GetTimestamp(), Status: model.AffiliateTransferStatusPending}
	require.NoError(t, db.Create(&request).Error)
	detail, err := model.GetAffiliateTransferRequestDetail(request.Id)
	require.NoError(t, err)
	require.Len(t, detail.RechargeSources, 1)
	assert.EqualValues(t, 190, detail.RechargeSources[0].CompleteTime)
	assert.Equal(t, 300, detail.RechargeSources[0].RebateQuota)
}

func TestTicketRefundConcurrentApproval(t *testing.T) {
	db, ticket := setupTicketRebateDB(t, 30000)
	if common.UsingMainDatabase(common.DatabaseTypeSQLite) {
		// SQLite has a single writer. The server databases exercise row locks.
		sqlDB, err := db.DB()
		require.NoError(t, err)
		sqlDB.SetMaxOpenConns(1)
	}
	req := model.AffiliateTransferRequest{UserId: ticketOtherID, TotalQuota: 1000, RechargeRebateQuota: 1000, Status: model.AffiliateTransferStatusPending, CreatedAt: 110}
	require.NoError(t, db.Create(&req).Error)
	info, err := model.GetTicketRefundInfo(ticket.Id, ticketOwnerID, 0, 0)
	require.NoError(t, err)
	require.True(t, info.CancelPendingTransfer)
	require.Equal(t, 1000, info.PendingReduction)
	finished := make(chan error, 1)
	go func() {
		finished <- model.ApproveAffiliateTransferRequest(req.Id, ticketStaffID)
	}()
	_, refundErr := model.ClearTicketOwnerQuota(ticket.Id, ticketStaffID, common.RoleRootUser, &info.TicketRefundPreview)
	approvalErr := <-finished
	wantCredit := 0
	if approvalErr == nil {
		// The previous confirmation offered to cancel a pending transfer,
		// so the new situation requires a fresh confirmation.
		require.ErrorIs(t, refundErr, model.ErrTicketRefundChanged)
		info, err = model.GetTicketRefundInfo(ticket.Id, ticketOwnerID, 0, 0)
		require.NoError(t, err)
		assert.Zero(t, info.PendingReduction)
		assert.False(t, info.CancelPendingTransfer)
		_, refundErr = model.ClearTicketOwnerQuota(ticket.Id, ticketStaffID, common.RoleRootUser, &info.TicketRefundPreview)
		wantCredit = 1000
	}
	require.NoError(t, refundErr)
	var inviter model.User
	require.NoError(t, db.First(&inviter, ticketOtherID).Error)
	assert.Equal(t, 9876+wantCredit, inviter.Quota)
	summary, err := model.GetAffiliateRebateSummary(ticketOtherID)
	require.NoError(t, err)
	assert.Equal(t, -wantCredit, summary.RechargeRebateQuota)
	assert.Nil(t, summary.PendingRequest)
	var count int64
	require.NoError(t, db.Model(&model.TicketRefund{}).Where("ticket_id = ?", ticket.Id).Count(&count).Error)
	assert.EqualValues(t, 1, count)
}

func TestTicketRefundRebateUsesLegacyRounding(t *testing.T) {
	db, ticket := setupTicketRebateDB(t, 15)
	require.NoError(t, db.Model(&model.TopUp{}).Where("trade_no = ?", "first").Updates(map[string]any{
		"amount": 15, "payment_provider": model.PaymentProviderCreem, "credited_quota": 0,
	}).Error)
	require.NoError(t, db.Model(&model.AffiliateRebateRateChange{}).Where("period = ?", 1).Updates(map[string]any{"period": 0, "invitee_cap_quota": 0}).Error)
	summary, err := model.GetAffiliateRebateSummary(ticketOtherID)
	require.NoError(t, err)
	require.Equal(t, 1, summary.RechargeRebateQuota)
	refund, err := model.ClearTicketOwnerQuota(ticket.Id, ticketStaffID, common.RoleRootUser, nil)
	require.NoError(t, err)
	assert.Equal(t, 1, refund.Receipt.RebateQuota)
}

func TestTicketRefundRebateExcludesForfeitedRewards(t *testing.T) {
	db, ticket := setupTicketRebateDB(t, 30000)
	// A's rebate was forfeited. Neither a second friend's paid rebate nor
	// their remaining available rebate should be taken for A's refund.
	friend := model.User{Id: 503, Username: "otherfriend", AffCode: "otherfriend", InviterId: ticketOtherID}
	require.NoError(t, db.Create(&friend).Error)
	require.NoError(t, db.Create(&model.TopUp{UserId: friend.Id, TradeNo: "second-friend", CreditedQuota: 20000, CompleteTime: 150, Status: common.TopUpStatusSuccess}).Error)
	require.NoError(t, db.Create(&[]model.AffiliateTransferRequest{
		{UserId: ticketOtherID, RechargeRebateQuota: 1000, TotalQuota: 1000, CreatedAt: 110, Status: model.AffiliateTransferStatusRejected, RejectedQuotaForfeitedAt: 120},
		{UserId: ticketOtherID, RechargeRebateQuota: 700, TotalQuota: 700, CreatedAt: 160, Status: model.AffiliateTransferStatusApproved},
	}).Error)
	result, err := model.ClearTicketOwnerQuota(ticket.Id, ticketStaffID, common.RoleRootUser, nil)
	require.NoError(t, err)
	assert.Zero(t, result.Receipt.RebateQuota)
	summary, err := model.GetAffiliateRebateSummary(ticketOtherID)
	require.NoError(t, err)
	assert.Equal(t, 300, summary.RechargeRebateQuota)
}

func TestTicketRefundRollbackOnInvalidPendingTransfer(t *testing.T) {
	db, ticket := setupTicketRebateDB(t, 30000)
	request := model.AffiliateTransferRequest{UserId: ticketOtherID, RechargeRebateQuota: 1000, TotalQuota: 900, Status: model.AffiliateTransferStatusPending}
	require.NoError(t, db.Create(&request).Error)
	_, err := model.ClearTicketOwnerQuota(ticket.Id, ticketStaffID, common.RoleRootUser, nil)
	require.Error(t, err)
	var owner model.User
	require.NoError(t, db.First(&owner, ticketOwnerID).Error)
	assert.Equal(t, 30000, owner.Quota)
	for _, record := range []any{&model.TicketRefund{}, &model.TicketRefundPart{}} {
		var count int64
		require.NoError(t, db.Model(record).Count(&count).Error)
		assert.Zero(t, count)
	}
}

func TestTicketRefundPreviewAndStaleConfirmation(t *testing.T) {
	db, ticket := setupTicketRebateDB(t, 10000)
	require.NoError(t, db.Create(&model.ActivityRewardAccount{UserID: ticketOwnerID, WheelQuota: 150, CashbackQuota: -200, PendingQuota: 500}).Error)
	now := strconv.FormatInt(common.GetTimestamp(), 10)
	url := "/?today_start=" + now + "&week_start=" + now
	preview := func() model.TicketRefundInfo {
		result := callTicketHandler(t, GetTicketRefundInfo, http.MethodGet, url, ticketStaffID, idParam(ticket.Id), nil, nil, "")
		require.True(t, result.Success, result.Message)
		var info model.TicketRefundInfo
		require.NoError(t, common.Unmarshal(result.Data, &info))
		return info
	}
	clear := func(info model.TicketRefundInfo) ticketResponse {
		body, err := common.Marshal(info.TicketRefundPreview)
		require.NoError(t, err)
		return callTicketHandler(t, ClearTicketOwnerQuota, http.MethodPost, "/", ticketStaffID, idParam(ticket.Id), nil, nil, string(body))
	}
	info := preview()
	assert.Equal(t, model.TicketRefundPreview{Quota: 10000, ActivityQuota: -50, InviterRebateReversal: 500}, info.TicketRefundPreview)
	assert.False(t, info.Processed)
	require.NoError(t, db.Model(&model.ActivityRewardAccount{}).Where("user_id = ?", ticketOwnerID).Update("wheel_quota", 100).Error)
	assert.Equal(t, model.ErrTicketRefundChanged.Key, clear(info).MessageKey)
	var owner model.User
	require.NoError(t, db.First(&owner, ticketOwnerID).Error)
	assert.Equal(t, 10000, owner.Quota)
	info = preview()
	assert.Equal(t, -100, info.ActivityQuota)
	response := clear(info)
	require.True(t, response.Success, response.Message)
	processed := preview()
	assert.True(t, processed.Processed)
	assert.Zero(t, processed.Quota)
	assert.Equal(t, 500, processed.InviterRebateReversal)
	assert.Equal(t, -100, processed.ActivityQuota)
	summary, err := model.GetAffiliateRebateSummary(ticketOtherID)
	require.NoError(t, err)
	assert.Equal(t, 500, summary.RechargeRebateQuota)
}

func TestTicketRefundPendingPriorityAndApproval(t *testing.T) {
	for _, tc := range []struct {
		name                                          string
		clear, paid, pending, signup, remaining, debt int
		cancelled                                     bool
	}{
		{name: "use available before touching pending", clear: 10000, pending: 700, remaining: 500},
		{name: "preserve registration rewards", clear: 30000, pending: 1000, signup: 150, remaining: 150},
		{name: "cancel exhausted transfer", clear: 30000, pending: 1000, cancelled: true},
		{name: "only paid amount becomes debt", clear: 30000, paid: 300, pending: 600, debt: -300, cancelled: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db, ticket := setupTicketRebateDB(t, tc.clear)
			if tc.paid > 0 {
				require.NoError(t, db.Create(&model.AffiliateTransferRequest{UserId: ticketOtherID, TotalQuota: tc.paid, RechargeRebateQuota: tc.paid, Status: model.AffiliateTransferStatusApproved, CreatedAt: 105}).Error)
			}
			require.NoError(t, db.Model(&model.User{}).Where("id = ?", ticketOtherID).Update("aff_quota", tc.signup).Error)
			request := model.AffiliateTransferRequest{UserId: ticketOtherID, TotalQuota: tc.pending + tc.signup, InviteRewardQuota: tc.signup, RechargeRebateQuota: tc.pending, Status: model.AffiliateTransferStatusPending, CreatedAt: 110}
			require.NoError(t, db.Create(&request).Error)
			adjustment, err := model.ClearTicketOwnerQuota(ticket.Id, ticketStaffID, common.RoleRootUser, nil)
			require.NoError(t, err)
			assert.Equal(t, min(1000, tc.clear/20), adjustment.Receipt.RebateQuota)
			assert.Equal(t, request.TotalQuota-tc.remaining, adjustment.Receipt.PendingReduction)
			summary, err := model.GetAffiliateRebateSummary(ticketOtherID)
			require.NoError(t, err)
			assert.Equal(t, tc.debt, summary.RechargeRebateQuota)
			assert.Equal(t, tc.signup, summary.InviteRewardQuota)
			detail, err := model.GetAffiliateTransferRequestDetail(request.Id)
			require.NoError(t, err)
			if tc.cancelled {
				assert.Nil(t, summary.PendingRequest)
				assert.Equal(t, model.AffiliateTransferStatusCancelled, detail.Status)
				require.Error(t, model.ApproveAffiliateTransferRequest(request.Id, ticketStaffID))
				require.Error(t, model.RejectAffiliateTransferRequest(request.Id, ticketStaffID, "retry"))
			} else {
				require.NotNil(t, summary.PendingRequest)
				assert.Equal(t, tc.remaining, detail.TotalQuota)
				assert.Equal(t, tc.signup, detail.InviteRewardQuota)
				if tc.remaining > tc.signup {
					require.Len(t, detail.RechargeSources, 1)
					assert.Equal(t, tc.remaining-tc.signup, detail.RechargeSources[0].RebateQuota)
				}
				approved, err := model.ReviewAffiliateTransferRequest(request.Id, ticketStaffID, model.AffiliateTransferStatusApproved, "")
				require.NoError(t, err)
				assert.Equal(t, tc.remaining, approved.TotalQuota)
			}
			var inviter model.User
			require.NoError(t, db.First(&inviter, ticketOtherID).Error)
			assert.Equal(t, 9876+tc.remaining, inviter.Quota)
			summary, err = model.GetAffiliateRebateSummary(ticketOtherID)
			require.NoError(t, err)
			assert.Equal(t, tc.debt, summary.RechargeRebateQuota)
			assert.Zero(t, summary.TotalPendingQuota)
		})
	}
}

func TestClearTicketOwnerQuotaZeroesARefundOwnersBalanceAndLogsIt(t *testing.T) {
	db := setupTicketControllerTestDB(t)
	require.NoError(t, db.Model(&model.User{}).Where("id = ?", ticketOwnerID).Update("quota", 1234).Error)
	refundTicket := createRefundTestTicket(t)
	clear := func(ticketID, staffID int) ticketResponse {
		return callTicketHandler(t, ClearTicketOwnerQuota, http.MethodPost, "/", staffID, idParam(ticketID), nil, nil, "")
	}
	ownerQuota := func() int {
		var owner model.User
		require.NoError(t, db.First(&owner, ticketOwnerID).Error)
		return owner.Quota
	}

	other := createTestTicket(t, ticketOwnerID, nil)
	assert.Equal(t, model.ErrTicketNotRefund.Key, clear(other.Id, ticketStaffID).MessageKey)
	assert.Equal(t, model.ErrTicketNotFound.Key, clear(refundTicket.Id+100, ticketStaffID).MessageKey)
	// An administrator cannot clear the balance of an administrator.
	require.NoError(t, db.Model(&model.User{}).Where("id IN ?", []int{ticketOwnerID, ticketOtherID}).Update("role", common.RoleAdminUser).Error)
	assert.Equal(t, "No permission to update users of same or higher permission level", clear(refundTicket.Id, ticketOtherID).MessageKey)
	assert.Equal(t, 1234, ownerQuota())

	cleared := clear(refundTicket.Id, ticketStaffID)
	require.True(t, cleared.Success, cleared.Message)
	assert.JSONEq(t, `{"from":1234,"to":0}`, string(cleared.Data))
	assert.Zero(t, ownerQuota())

	// The owner sees the change in their top-up logs; staff see it in the audit log.
	expectedParams, err := common.Marshal(model.AuditFields{
		"ticket_id": refundTicket.Id, "target_user_id": ticketOwnerID, "target_username": "owner",
		"mode": "override", "requested_quota": 0, "from": 1234, "to": 0,
	})
	require.NoError(t, err)
	logs, total, err := model.GetUserLogs(ticketOwnerID, model.LogFilter{Type: model.LogTypeTopup}, 0, 20)
	require.NoError(t, err)
	require.EqualValues(t, 1, total)
	assert.Equal(t, "Cleared user quota from 1234 to 0 for refund ticket #"+strconv.Itoa(refundTicket.Id), logs[0].Content)
	var logOther model.AuditOther
	require.NoError(t, common.UnmarshalJsonStr(logs[0].Other, &logOther))
	require.NotNil(t, logOther.Op)
	assert.Equal(t, "ticket.refund_clear_quota", logOther.Op.Action)
	params, err := common.Marshal(logOther.Op.Params)
	require.NoError(t, err)
	assert.JSONEq(t, string(expectedParams), string(params))
	var audits []model.AuditLog
	require.NoError(t, model.LOG_DB.Find(&audits).Error)
	require.Len(t, audits, 1)
	assert.Equal(t, ticketStaffID, audits[0].UserId)
	assert.Equal(t, "ticket.refund_clear_quota", audits[0].Action)
	assert.True(t, audits[0].Success)

	// Nothing is left to clear, and an overdrawn owner is never credited.
	assert.Equal(t, model.ErrTicketOwnerNoQuota.Key, clear(refundTicket.Id, ticketStaffID).MessageKey)
	require.NoError(t, db.Model(&model.User{}).Where("id = ?", ticketOwnerID).Update("quota", -50).Error)
	assert.Equal(t, model.ErrTicketOwnerNoQuota.Key, clear(refundTicket.Id, ticketStaffID).MessageKey)
	assert.Equal(t, -50, ownerQuota())
}
