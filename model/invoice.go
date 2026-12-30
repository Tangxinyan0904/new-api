package model

import (
	"errors"
	"math"
	"strconv"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/shopspring/decimal"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

var (
	ErrInvoiceInvalid         = common.NewMessage("Invalid invoice parameters")
	ErrInvoiceLimit           = common.NewMessage("Invoice amount exceeds the available allowance")
	ErrInvoiceMinimumRecharge = common.NewMessage("The total eligible top-up amount is below the invoice minimum")
	ErrInvoiceNotFound        = common.NewMessage("Invoice record not found")
	ErrInvoiceState           = common.NewMessage("The invoice status cannot be changed")
)

const (
	InvoicePending          = "pending"
	InvoiceProcessing       = "processing"
	InvoiceIssued           = "issued"
	InvoiceRejected         = "rejected"
	invoiceMaxCents   int64 = (1 << 53) - 1 // All API cent values must be exact JS integers.
)

type InvoiceApplication struct {
	ID           int           `json:"id" gorm:"primaryKey"`
	UserID       int           `json:"user_id" gorm:"not null;index:idx_invoice_user_status"`
	AmountCents  int64         `json:"amount_cents" gorm:"not null"`
	Status       string        `json:"status" gorm:"type:varchar(16);not null;index:idx_invoice_user_status;index"`
	ExpectedDate string        `json:"expected_date" gorm:"type:varchar(10)"`
	Contact      string        `json:"contact" gorm:"type:varchar(256)"`
	Details      string        `json:"details" gorm:"type:text"`
	Note         string        `json:"note" gorm:"type:text"`
	AdminID      int           `json:"admin_id"`
	CreatedAt    int64         `json:"created_at"`
	UpdatedAt    int64         `json:"updated_at"`
	Attachments  []InvoiceFile `json:"attachments" gorm:"-"`
}

type InvoiceFile struct {
	ID            int    `json:"id" gorm:"primaryKey"`
	ApplicationID int    `json:"-" gorm:"not null;index"`
	Kind          string `json:"kind" gorm:"type:varchar(12);not null"`
	Name          string `json:"name" gorm:"type:varchar(255)"`
	MIME          string `json:"mime" gorm:"type:varchar(100)"`
	Size          int    `json:"size"`
	Data          []byte `json:"-"`
}

type InvoiceAdjustment struct {
	ID          int     `json:"id" gorm:"primaryKey"`
	UserID      int     `json:"user_id" gorm:"not null;index:idx_invoice_adjust_user_kind"`
	AdminID     int     `json:"admin_id" gorm:"not null"`
	AmountCents int64   `json:"amount_cents" gorm:"not null"`
	Kind        string  `json:"kind" gorm:"type:varchar(16);not null;index:idx_invoice_adjust_user_kind"`
	Note        string  `json:"note" gorm:"type:text"`
	QuotaDelta  int64   `json:"quota_delta"`
	QuotaPerUSD float64 `json:"quota_per_usd"`
	CNYPerUSD   float64 `json:"cny_per_usd"`
	CreatedAt   int64   `json:"created_at"`
}

// recordWalletCredit is called in the transaction that holds the wallet lock.
// Round the cumulative movement at the same conversion terms. Splitting a credit
// into several edits, or undoing those edits, cannot manufacture extra cents.
func (credit *InvoiceAdjustment) recordWalletCredit(tx *gorm.DB) error {
	if !(credit.QuotaPerUSD > 0) || math.IsInf(credit.QuotaPerUSD, 0) || !(credit.CNYPerUSD > 0) || math.IsInf(credit.CNYPerUSD, 0) {
		return ErrInvoiceInvalid
	}
	var terms []struct {
		QuotaPerUSD float64
		CNYPerUSD   float64
		NetQuota    decimal.Decimal
		NetCents    decimal.Decimal
	}
	if err := tx.Model(&InvoiceAdjustment{}).Select("quota_per_usd, cny_per_usd, SUM(quota_delta) AS net_quota, SUM(amount_cents) AS net_cents").
		Where("user_id = ? AND kind = ?", credit.UserID, credit.Kind).Group("quota_per_usd, cny_per_usd").Scan(&terms).Error; err != nil {
		return err
	}
	netQuota, previousCents, allCents := decimal.NewFromInt(credit.QuotaDelta), decimal.Zero, decimal.Zero
	for _, term := range terms {
		allCents = allCents.Add(term.NetCents)
		if term.QuotaPerUSD == credit.QuotaPerUSD && term.CNYPerUSD == credit.CNYPerUSD {
			netQuota = netQuota.Add(term.NetQuota)
			previousCents = term.NetCents
		}
	}
	cents := netQuota.Mul(decimal.NewFromFloat(credit.CNYPerUSD)).Shift(2).DivRound(decimal.NewFromFloat(credit.QuotaPerUSD), 0).Sub(previousCents)
	maxCents := decimal.NewFromInt(invoiceMaxCents)
	if cents.Abs().GreaterThan(maxCents) || allCents.Add(cents).Abs().GreaterThan(maxCents) {
		return ErrWalletQuotaLimitExceeded
	}
	credit.AmountCents = cents.IntPart()
	return tx.Create(credit).Error
}

type InvoiceSummary struct {
	ConsumedCents          int64 `json:"consumed_cents"`
	MinimumRechargeCents   int64 `json:"minimum_recharge_cents"`
	RechargeShortfallCents int64 `json:"recharge_shortfall_cents"`
	AvailableCents         int64 `json:"available_cents"`
	PaidCents              int64 `json:"paid_cents"`
	ManualCents            int64 `json:"manual_cents"`
	AdjustmentCents        int64 `json:"adjustment_cents"`
	ReservedCents          int64 `json:"reserved_cents"`
	IssuedCents            int64 `json:"issued_cents"`
}

// unallocatedCents may be negative after a usage refund or finance correction.
// Keep the deficit for issue-time checks and floor only the display amount.
func (s InvoiceSummary) unallocatedCents() int64 {
	return s.ConsumedCents + s.AdjustmentCents - s.ReservedCents - s.IssuedCents
}

type InvoiceFileInput struct {
	Name, MIME string
	Data       []byte
}
type InvoiceApplicationInput struct {
	AmountCents                    int64
	ExpectedDate, Contact, Details string
	Files                          []InvoiceFileInput
}
type InvoiceReviewInput struct {
	Status, Note string
	Receipt      *InvoiceFileInput
}

func invoiceRecordError(err error) error {
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return ErrInvoiceNotFound
	}
	return err
}

// Lock the same user row used by manual wallet changes. On SQLite take the write
// lock up front so a concurrent reader cannot later race promotion to writer.
func lockInvoiceOwner(tx *gorm.DB, userID int) error {
	if userID <= 0 {
		return ErrInvoiceInvalid
	}
	if common.UsingMainDatabase(common.DatabaseTypeSQLite) {
		result := tx.Model(&User{}).Where("id = ?", userID).UpdateColumn("quota", gorm.Expr("quota"))
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			return ErrInvoiceNotFound
		}
		return nil
	}
	return invoiceRecordError(lockForUpdate(tx).Select("id").First(&User{}, userID).Error)
}

func GetInvoiceSummary(userID int) (summary InvoiceSummary, err error) {
	if userID <= 0 {
		return summary, ErrInvoiceInvalid
	}
	err = DB.Transaction(func(tx *gorm.DB) error {
		var sumErr error
		summary, sumErr = invoiceSummary(tx, userID)
		return sumErr
	})
	return
}

func invoiceSummary(tx *gorm.DB, userID int) (InvoiceSummary, error) {
	var result InvoiceSummary
	// Use the same lifetime counter shown as account usage. Reading the primary
	// database keeps invoicing independent of log retention and the log database.
	var user User
	if err := tx.Select("used_quota").First(&user, userID).Error; err != nil {
		return result, invoiceRecordError(err)
	}
	unit, rate := operation_setting.InvoiceConversionSnapshot()
	if !(unit > 0) || math.IsInf(unit, 0) || !(rate > 0) || math.IsInf(rate, 0) {
		return result, ErrInvoiceInvalid
	}
	consumed := decimal.NewFromInt(int64(max(user.UsedQuota, 0))).
		Mul(decimal.NewFromFloat(rate)).Shift(2).DivRound(decimal.NewFromFloat(unit), 0)
	if consumed.GreaterThan(decimal.NewFromInt(invoiceMaxCents)) {
		return result, ErrInvoiceInvalid
	}
	result.ConsumedCents = consumed.IntPart()

	// Epay quotes RMB. Stripe/Creem/Waffo do not persist the order currency.
	// Some subscription payments have a shadow TopUp with the same trade number.
	rows, err := tx.Model(&TopUp{}).Select("money").Where("user_id = ? AND status = ? AND payment_provider = ? AND (amount > 0 OR credit_quota > 0) AND money > 0", userID, common.TopUpStatusSuccess, PaymentProviderEpay).
		Where("NOT EXISTS (?)", tx.Model(&SubscriptionOrder{}).Select("1").Where("subscription_orders.trade_no = top_ups.trade_no")).Rows()
	if err != nil {
		return result, err
	}
	defer rows.Close()
	for rows.Next() {
		var money float64
		if err := rows.Scan(&money); err != nil {
			return result, err
		}
		if math.IsNaN(money) || math.IsInf(money, 0) {
			return result, ErrInvoiceInvalid
		}
		// Epay received the exact result of FormatFloat('f',2), including for
		// historical order prices with fractional cents before checkout rounding.
		paid, err := decimal.NewFromString(strconv.FormatFloat(money, 'f', 2, 64))
		if err != nil {
			return result, err
		}
		cents := paid.Shift(2)
		if cents.GreaterThan(decimal.NewFromInt(invoiceMaxCents - result.PaidCents)) {
			return result, ErrInvoiceInvalid
		}
		result.PaidCents += cents.IntPart()
	}
	if err := rows.Err(); err != nil {
		return result, err
	}
	if err := rows.Close(); err != nil {
		return result, err
	}
	var credits []struct {
		Kind  string
		Total int64
	}
	if err := tx.Model(&InvoiceAdjustment{}).Select("kind, SUM(amount_cents) AS total").Where("user_id = ?", userID).Group("kind").Scan(&credits).Error; err != nil {
		return result, err
	}
	for _, credit := range credits {
		if credit.Total > invoiceMaxCents || credit.Total < -invoiceMaxCents {
			return result, ErrInvoiceInvalid
		}
		switch credit.Kind {
		case "manual_credit":
			result.ManualCents = credit.Total
		case "correction":
			result.AdjustmentCents = credit.Total
		}
	}
	var sums []struct {
		Status string
		Total  int64
	}
	if err := tx.Model(&InvoiceApplication{}).Select("status, SUM(amount_cents) AS total").Where("user_id = ? AND status IN ?", userID, []string{InvoicePending, InvoiceProcessing, InvoiceIssued}).Group("status").Scan(&sums).Error; err != nil {
		return result, err
	}
	for _, s := range sums {
		if s.Total < 0 || s.Total > invoiceMaxCents {
			return result, ErrInvoiceInvalid
		}
		if s.Status == InvoiceIssued {
			result.IssuedCents = s.Total
		} else {
			result.ReservedCents += s.Total
		}
	}
	result.AvailableCents = result.unallocatedCents()
	if result.ReservedCents > invoiceMaxCents || result.AvailableCents > invoiceMaxCents {
		return result, ErrInvoiceInvalid
	}
	result.AvailableCents = max(result.AvailableCents, 0)
	result.MinimumRechargeCents, err = operation_setting.ParseInvoiceMinimumRecharge(operation_setting.GetInvoiceSettings().MinimumRechargeCNY)
	if err != nil {
		return result, err
	}
	if result.MinimumRechargeCents > 0 {
		// Only paid top-ups and wallet credit adjustments count toward lifetime
		// recharge. Reserving or issuing an invoice never consumes this total.
		missing := result.MinimumRechargeCents - result.PaidCents - result.ManualCents
		result.RechargeShortfallCents = min(max(0, missing), invoiceMaxCents)
	}
	return result, nil
}

func CreateInvoiceApplication(userID int, input InvoiceApplicationInput) (*InvoiceApplication, error) {
	app := InvoiceApplication{UserID: userID, AmountCents: input.AmountCents, ExpectedDate: strings.TrimSpace(input.ExpectedDate), Contact: strings.TrimSpace(input.Contact), Details: strings.TrimSpace(input.Details), Status: InvoicePending}
	if app.AmountCents <= 0 || app.AmountCents > invoiceMaxCents || app.Contact == "" || len([]rune(app.Contact)) > 256 || (app.Details == "" && len(input.Files) == 0) || len([]rune(app.Details)) > 4000 || len(input.Files) > 4 {
		return nil, ErrInvoiceInvalid
	}
	if _, err := time.Parse("2006-01-02", app.ExpectedDate); err != nil {
		return nil, ErrInvoiceInvalid
	}
	// Prevent SQL debug/slow/error logging from interpolating private invoice fields.
	err := DB.Session(&gorm.Session{Logger: logger.Discard}).Transaction(func(tx *gorm.DB) error {
		if err := lockInvoiceOwner(tx, userID); err != nil {
			return err
		}
		summary, err := invoiceSummary(tx, userID)
		if err != nil {
			return err
		}
		if summary.RechargeShortfallCents > 0 {
			return ErrInvoiceMinimumRecharge
		}
		if app.AmountCents > summary.AvailableCents {
			return ErrInvoiceLimit
		}
		if err := tx.Create(&app).Error; err != nil {
			return err
		}
		return storeInvoiceFiles(tx, &app, "support", input.Files)
	})
	if err != nil {
		return nil, err
	}
	return &app, nil
}

func storeInvoiceFiles(tx *gorm.DB, app *InvoiceApplication, kind string, inputs []InvoiceFileInput) error {
	app.Attachments = make([]InvoiceFile, 0, len(inputs))
	for _, input := range inputs {
		if input.Name == "" || len([]rune(input.Name)) > 255 || input.MIME == "" || len(input.MIME) > 100 || len(input.Data) == 0 {
			return ErrInvoiceInvalid
		}
		item := InvoiceFile{ApplicationID: app.ID, Kind: kind, Name: input.Name, MIME: input.MIME, Data: input.Data, Size: len(input.Data)}
		if err := tx.Create(&item).Error; err != nil {
			return err
		}
		item.Data = nil
		app.Attachments = append(app.Attachments, item)
	}
	return nil
}

func ListInvoiceApplications(userID int, status string, offset, limit int) ([]InvoiceApplication, int64, error) {
	q := DB.Model(&InvoiceApplication{})
	if userID < 0 || offset < 0 || limit <= 0 || limit > 100 {
		return nil, 0, ErrInvoiceInvalid
	}
	if userID > 0 {
		q = q.Where("user_id = ?", userID)
	}
	if status != "" {
		switch status {
		case InvoicePending, InvoiceProcessing, InvoiceIssued, InvoiceRejected:
			q = q.Where("status = ?", status)
		default:
			return nil, 0, ErrInvoiceInvalid
		}
	}
	var count int64
	if err := q.Count(&count).Error; err != nil {
		return nil, 0, err
	}
	apps := []InvoiceApplication{}
	if err := q.Order("id DESC").Offset(offset).Limit(limit).Find(&apps).Error; err != nil {
		return nil, 0, err
	}
	if err := loadInvoiceAttachments(DB, apps); err != nil {
		return nil, 0, err
	}
	return apps, count, nil
}

func loadInvoiceAttachments(tx *gorm.DB, apps []InvoiceApplication) error {
	if len(apps) == 0 {
		return nil
	}
	ids := make([]int, 0, len(apps))
	indices := make(map[int]int, len(apps))
	for i := range apps {
		id := apps[i].ID
		ids = append(ids, id)
		indices[id] = i
		apps[i].Attachments = []InvoiceFile{}
	}
	var files []InvoiceFile
	if err := tx.Omit("Data").Where("application_id IN ?", ids).Order("id").Find(&files).Error; err != nil {
		return err
	}
	for _, file := range files {
		i := indices[file.ApplicationID]
		apps[i].Attachments = append(apps[i].Attachments, file)
	}
	return nil
}

func GetInvoiceApplication(id, userID int) (*InvoiceApplication, error) {
	if id <= 0 || userID < 0 {
		return nil, ErrInvoiceInvalid
	}
	apps := make([]InvoiceApplication, 1)
	q := DB.Where("id = ?", id)
	if userID > 0 {
		q = q.Where("user_id = ?", userID)
	}
	if err := q.First(&apps[0]).Error; err != nil {
		return nil, invoiceRecordError(err)
	}
	if err := loadInvoiceAttachments(DB, apps); err != nil {
		return nil, err
	}
	return &apps[0], nil
}

func GetInvoiceFile(id, fileID, userID int) (*InvoiceFile, error) {
	if id <= 0 || fileID <= 0 || userID < 0 {
		return nil, ErrInvoiceInvalid
	}
	q := DB.Where("id = ? AND application_id = ?", fileID, id)
	if userID > 0 {
		q = q.Where("application_id IN (?)", DB.Model(&InvoiceApplication{}).Select("id").Where("user_id = ?", userID))
	}
	var file InvoiceFile
	if err := q.First(&file).Error; err != nil {
		return nil, invoiceRecordError(err)
	}
	return &file, nil
}

func ReviewInvoiceApplication(id, adminID int, input InvoiceReviewInput) (*InvoiceApplication, error) {
	note := strings.TrimSpace(input.Note)
	if id <= 0 || adminID <= 0 || len([]rune(note)) > 1000 || (input.Status == InvoiceRejected && note == "") || (input.Receipt != nil) != (input.Status == InvoiceIssued) {
		return nil, ErrInvoiceInvalid
	}
	if input.Status != InvoiceProcessing && input.Status != InvoiceIssued && input.Status != InvoiceRejected {
		return nil, ErrInvoiceInvalid
	}
	var owner InvoiceApplication
	if err := DB.Select("user_id").First(&owner, id).Error; err != nil {
		return nil, invoiceRecordError(err)
	}
	apps := make([]InvoiceApplication, 1)
	result := &apps[0]
	// Prevent SQL debug/slow/error logging from interpolating private invoice fields.
	err := DB.Session(&gorm.Session{Logger: logger.Discard}).Transaction(func(tx *gorm.DB) error {
		if err := lockInvoiceOwner(tx, owner.UserID); err != nil {
			return err
		}
		if err := lockForUpdate(tx).First(result, id).Error; err != nil {
			return invoiceRecordError(err)
		}
		if result.Status != InvoicePending && result.Status != InvoiceProcessing || result.Status == input.Status {
			return ErrInvoiceState
		}
		if input.Status == InvoiceIssued {
			sum, err := invoiceSummary(tx, owner.UserID)
			if err != nil {
				return err
			}
			if sum.unallocatedCents() < 0 {
				return ErrInvoiceLimit
			}
			if err := storeInvoiceFiles(tx, result, "receipt", []InvoiceFileInput{*input.Receipt}); err != nil {
				return err
			}
		}
		result.Status, result.Note, result.AdminID = input.Status, note, adminID
		if err := tx.Save(result).Error; err != nil {
			return err
		}
		return loadInvoiceAttachments(tx, apps)
	})
	if err != nil {
		return nil, err
	}
	return result, nil
}

func AddInvoiceAdjustment(userID, adminID int, amountCents int64, reason string) error {
	reason = strings.TrimSpace(reason)
	if adminID <= 0 || amountCents == 0 || amountCents > invoiceMaxCents || amountCents < -invoiceMaxCents || reason == "" || len([]rune(reason)) > 1000 {
		return ErrInvoiceInvalid
	}
	return DB.Session(&gorm.Session{Logger: logger.Discard}).Transaction(func(tx *gorm.DB) error {
		if err := lockInvoiceOwner(tx, userID); err != nil {
			return err
		}
		if err := tx.Create(&InvoiceAdjustment{UserID: userID, AdminID: adminID, AmountCents: amountCents, Kind: "correction", Note: reason}).Error; err != nil {
			return err
		}
		_, err := invoiceSummary(tx, userID)
		return err
	})
}

func ListInvoiceAdjustments(userID, offset, limit int) ([]InvoiceAdjustment, int64, error) {
	if userID < 0 || offset < 0 || limit <= 0 || limit > 100 {
		return nil, 0, ErrInvoiceInvalid
	}
	q := DB.Model(&InvoiceAdjustment{})
	if userID > 0 {
		q = q.Where("user_id = ?", userID)
	}
	var count int64
	if err := q.Count(&count).Error; err != nil {
		return nil, 0, err
	}
	items := []InvoiceAdjustment{}
	err := q.Order("id DESC").Offset(offset).Limit(limit).Find(&items).Error
	return items, count, err
}
