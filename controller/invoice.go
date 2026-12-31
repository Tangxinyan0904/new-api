package controller

import (
	"bytes"
	"errors"
	"fmt"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"mime"
	"net/http"
	"path"
	"strconv"
	"strings"
	"unicode"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
	_ "golang.org/x/image/webp"
)

var (
	errInvoiceFiles   = common.NewMessage("Attach up to four PNG, JPEG or WebP images of at most 1 MB each.")
	errInvoiceReceipt = common.NewMessage("Upload one PDF, PNG, JPEG or WebP invoice of at most 8 MB.")
)

func invoiceError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, model.ErrInvoiceNotFound):
		common.ApiErrorStatus(c, http.StatusNotFound, err)
	case errors.Is(err, model.ErrInvoiceState), errors.Is(err, model.ErrInvoiceLimit), errors.Is(err, model.ErrInvoiceMinimumRecharge),
		errors.Is(err, model.ErrInvoiceFeeBalance), errors.Is(err, model.ErrInvoiceFeeConversion), errors.Is(err, model.ErrInvoiceTermsChanged),
		errors.Is(err, model.ErrInvoiceDuplicate), errors.Is(err, model.ErrWalletQuotaLimitExceeded):
		common.ApiErrorStatus(c, http.StatusConflict, err)
	case errors.Is(err, model.ErrInvoiceInvalid), errors.Is(err, model.ErrInvoiceConfirmation), errors.Is(err, errInvoiceFiles), errors.Is(err, errInvoiceReceipt):
		common.ApiErrorStatus(c, http.StatusBadRequest, err)
	default:
		common.SysError("invoice operation failed: " + err.Error())
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Unable to process the invoice request"))
	}
}

// Only a finance route may pass ownerID=0 to model queries.
func invoiceUserID(c *gin.Context) (int, bool) {
	id := c.GetInt("id")
	if id <= 0 {
		common.ApiErrorStatus(c, http.StatusUnauthorized, common.NewMessage("Unauthorized"))
		return 0, false
	}
	return id, true
}

func GetSelfInvoiceSummary(c *gin.Context) {
	if id, ok := invoiceUserID(c); ok {
		invoiceSummary(c, id)
	}
}

func GetStaffInvoiceSummary(c *gin.Context) {
	id, err := strconv.Atoi(c.Query("user_id"))
	if err != nil || id <= 0 {
		invoiceError(c, model.ErrInvoiceInvalid)
		return
	}
	invoiceSummary(c, id)
}

func invoiceSummary(c *gin.Context, userID int) {
	summary, err := model.GetInvoiceSummary(userID)
	if err != nil {
		invoiceError(c, err)
		return
	}
	if c.GetInt("id") != userID {
		summary.Terms = nil // Never expose the applicant's wallet capacity to another user.
	}
	common.ApiSuccess(c, summary)
}

func ListSelfInvoices(c *gin.Context) {
	if id, ok := invoiceUserID(c); ok {
		listInvoices(c, id)
	}
}

func ListStaffInvoices(c *gin.Context) { listInvoices(c, 0) }

func listInvoices(c *gin.Context, ownerID int) {
	page := common.GetPageQuery(c)
	status := c.Query("status")
	items, total, err := model.ListInvoiceApplications(ownerID, status, page.GetStartIdx(), page.PageSize)
	if err != nil {
		invoiceError(c, err)
		return
	}
	page.SetItems(items)
	page.SetTotal(int(total))
	common.ApiSuccess(c, page)
}

func invoiceFiles(c *gin.Context, receipt bool) ([]model.InvoiceFileInput, error) {
	field, limit, count, invalid := "files", int64(1<<20), 4, errInvoiceFiles
	if receipt {
		field, limit, count, invalid = "receipt", 8<<20, 1, errInvoiceReceipt
	}
	maxBody := int64(count)*limit + (64 << 10)
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxBody)
	if err := c.Request.ParseMultipartForm(maxBody); err != nil {
		return nil, invalid
	}
	form := c.Request.MultipartForm
	defer form.RemoveAll()
	headers := form.File[field]
	if len(form.File) > 1 || (len(form.File) == 1 && len(headers) == 0) || len(headers) > count {
		return nil, invalid
	}
	files := make([]model.InvoiceFileInput, 0, len(headers))
	for _, header := range headers {
		if header.Size <= 0 || header.Size > limit {
			return nil, invalid
		}
		file, err := header.Open()
		if err != nil {
			return nil, invalid
		}
		data, err := io.ReadAll(io.LimitReader(file, limit+1))
		_ = file.Close()
		if err != nil || int64(len(data)) > limit {
			return nil, invalid
		}
		mediaType := http.DetectContentType(data)
		var ext string
		switch mediaType {
		case "application/pdf":
			if !receipt || !bytes.Contains(data[max(0, len(data)-1024):], []byte("%%EOF")) {
				return nil, invalid
			}
			ext = ".pdf"
		case "image/png", "image/jpeg", "image/webp":
			cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
			if err != nil || cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > 64_000_000/cfg.Height || mediaType != "image/"+format {
				return nil, invalid
			}
			ext = "." + format
			if format == "jpeg" {
				ext = ".jpg"
			}
		default:
			return nil, invalid
		}
		// A receiver's OS must never interpret a supplied filename as a path or executable.
		name := path.Base(strings.ReplaceAll(header.Filename, `\`, "/"))
		originalExt := strings.ToLower(path.Ext(name))
		if originalExt != ext && !(ext == ".jpg" && originalExt == ".jpeg") {
			return nil, invalid
		}
		stem := strings.Map(func(r rune) rune {
			if unicode.IsLetter(r) || unicode.IsDigit(r) || r == '-' || r == '_' || r == ' ' {
				return r
			}
			return '_'
		}, strings.TrimSuffix(name, path.Ext(name)))
		stem = strings.TrimSpace(stem)
		if stem == "" {
			stem = "invoice"
		}
		runes := []rune(stem)
		name = string(runes[:min(60, len(runes))]) + ext
		files = append(files, model.InvoiceFileInput{Name: name, MIME: mediaType, Data: data})
	}
	return files, nil
}

func CreateSelfInvoice(c *gin.Context) {
	id, ok := invoiceUserID(c)
	if !ok {
		return
	}
	files, err := invoiceFiles(c, false)
	if err != nil {
		invoiceError(c, err)
		return
	}
	input := model.InvoiceApplicationInput{ExpectedDate: c.PostForm("expected_date"), Contact: strings.TrimSpace(c.PostForm("contact")), Details: strings.TrimSpace(c.PostForm("details")), Files: files}
	input.AmountCents, err = strconv.ParseInt(c.PostForm("amount_cents"), 10, 64)
	if err != nil {
		invoiceError(c, model.ErrInvoiceInvalid)
		return
	}
	input.TermsRevision = c.PostForm("terms_revision")
	input.SubmissionID = c.PostForm("submission_id")
	input.Confirmation = c.PostForm("confirmation")
	if quoted, ok := c.GetPostForm("fee_cents"); ok {
		input.ExpectedFeeCents, err = strconv.ParseInt(quoted, 10, 64)
		if err != nil || input.ExpectedFeeCents < 0 {
			invoiceError(c, model.ErrInvoiceInvalid)
			return
		}
	}
	item, err := model.CreateInvoiceApplication(id, input)
	if err != nil {
		invoiceError(c, err)
		return
	}
	if item.FeeQuota > 0 {
		model.RecordLog(id, model.LogTypeSystem, common.NewMessage("Charged {{amount}} for invoice application #{{id}}", map[string]any{"id": item.ID, "amount": fmt.Sprintf("¥%d.%02d", item.FeeCents/100, item.FeeCents%100)}))
	}
	service.NotifyInvoice(*item)
	common.ApiSuccess(c, item)
}

func ReviewInvoice(c *gin.Context) {
	adminID, ok := invoiceUserID(c)
	if !ok {
		return
	}
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil || id <= 0 {
		invoiceError(c, model.ErrInvoiceNotFound)
		return
	}
	files, err := invoiceFiles(c, true)
	if err != nil {
		invoiceError(c, err)
		return
	}
	input := model.InvoiceReviewInput{Status: c.PostForm("status"), Note: strings.TrimSpace(c.PostForm("note"))}
	if (input.Status == model.InvoiceIssued) != (len(files) == 1) {
		invoiceError(c, errInvoiceReceipt)
		return
	}
	if len(files) > 0 {
		input.Receipt = &files[0]
	}
	item, err := model.ReviewInvoiceApplication(id, adminID, input)
	if err != nil {
		invoiceError(c, err)
		return
	}
	if item.Status == model.InvoiceRejected && item.FeeQuota > 0 {
		model.RecordLog(item.UserID, model.LogTypeSystem, common.NewMessage("Refunded {{amount}} for rejected invoice application #{{id}}", map[string]any{"id": item.ID, "amount": fmt.Sprintf("¥%d.%02d", item.FeeCents/100, item.FeeCents%100)}))
	}
	service.NotifyInvoice(*item)
	common.ApiSuccess(c, item)
}

func DownloadSelfInvoiceFile(c *gin.Context) {
	if id, ok := invoiceUserID(c); ok {
		downloadInvoiceFile(c, id)
	}
}

func DownloadStaffInvoiceFile(c *gin.Context) { downloadInvoiceFile(c, 0) }

func downloadInvoiceFile(c *gin.Context, ownerID int) {
	id, err := strconv.Atoi(c.Param("id"))
	fileID, fileErr := strconv.Atoi(c.Param("fileId"))
	if err != nil || fileErr != nil || id <= 0 || fileID <= 0 {
		invoiceError(c, model.ErrInvoiceNotFound)
		return
	}
	file, err := model.GetInvoiceFile(id, fileID, ownerID)
	if err != nil {
		invoiceError(c, err)
		return
	}
	c.Header("Cache-Control", "private, no-store")
	c.Header("Content-Security-Policy", "sandbox; default-src 'none'")
	c.Header("X-Content-Type-Options", "nosniff")
	c.Header("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": file.Name}))
	c.Data(http.StatusOK, file.MIME, file.Data)
}

func ListInvoiceAdjustments(c *gin.Context) {
	page := common.GetPageQuery(c)
	userID := 0
	if filter, exists := c.GetQuery("user_id"); exists {
		var err error
		userID, err = strconv.Atoi(filter)
		if err != nil || userID <= 0 {
			invoiceError(c, model.ErrInvoiceInvalid)
			return
		}
	}
	items, total, err := model.ListInvoiceAdjustments(userID, page.GetStartIdx(), page.PageSize)
	if err != nil {
		invoiceError(c, err)
		return
	}
	page.SetItems(items)
	page.SetTotal(int(total))
	common.ApiSuccess(c, page)
}

func AdjustInvoiceAllowance(c *gin.Context) {
	adminID, ok := invoiceUserID(c)
	if !ok {
		return
	}
	var input struct {
		UserID      int    `json:"user_id"`
		AmountCents int64  `json:"amount_cents"`
		Note        string `json:"note"`
	}
	if err := common.DecodeJsonBody(http.MaxBytesReader(c.Writer, c.Request.Body, 32<<10), &input); err != nil {
		invoiceError(c, model.ErrInvoiceInvalid)
		return
	}
	if err := model.AddInvoiceAdjustment(input.UserID, adminID, input.AmountCents, input.Note); err != nil {
		invoiceError(c, err)
		return
	}
	common.ApiSuccess(c, nil)
}
