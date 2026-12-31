package model

import (
	"bytes"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/glebarez/sqlite"
	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/mysql"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

// INVOICE_MATRIX_DSN must name a disposable database. For upgrade runs create
// the schema with the latest release first and set INVOICE_MATRIX_UPGRADE=1.
func TestInvoiceDatabaseMatrix(t *testing.T) {
	dialect, dsn := os.Getenv("INVOICE_MATRIX_DIALECT"), os.Getenv("INVOICE_MATRIX_DSN")
	var driver gorm.Dialector
	switch dialect {
	case "", "sqlite":
		dialect = "sqlite"
		if dsn == "" {
			dsn = filepath.Join(t.TempDir(), "invoice.db") + "?_pragma=busy_timeout(10000)"
		}
		driver = sqlite.Open(dsn)
	case "mysql":
		require.NotEmpty(t, dsn)
		driver = mysql.Open(dsn)
	case "postgres":
		require.NotEmpty(t, dsn)
		driver = postgres.Open(dsn)
	default:
		t.Fatalf("unsupported dialect %q", dialect)
	}
	db, err := gorm.Open(driver, &gorm.Config{})
	require.NoError(t, err)
	pool, err := db.DB()
	require.NoError(t, err)
	prev, prevLog, prevType, prevLogType := DB, LOG_DB, common.MainDatabaseType(), common.LogDatabaseType()
	prevUnit, prevRedis, prevDisplayRate := common.QuotaPerUnit, common.RedisEnabled, operation_setting.USDExchangeRate
	rateKey := operation_setting.InvoiceRateOptionKey
	prevRate := operation_setting.GetInvoiceSettings().AdminCreditCNYPerUSD
	minimumKey := operation_setting.InvoiceMinimumRechargeOptionKey
	prevMinimum := operation_setting.GetInvoiceSettings().MinimumRechargeCNY
	previousPolicy := operation_setting.GetInvoiceSettings().ApplicationPolicy
	prevOptions := common.OptionMap
	DB, LOG_DB = db, db
	common.QuotaPerUnit, common.RedisEnabled, common.OptionMap = 100, false, map[string]string{}
	common.SetDatabaseTypes(common.DatabaseType(dialect), common.DatabaseType(dialect))
	initCol()
	t.Cleanup(func() {
		assert.NoError(t, updateOptionMap(operation_setting.InvoicePolicyOptionKey, previousPolicy))
		assert.NoError(t, updateOptionMap(minimumKey, prevMinimum))
		assert.NoError(t, updateOptionMap("USDExchangeRate", strconv.FormatFloat(prevDisplayRate, 'f', -1, 64)))
		assert.NoError(t, updateOptionMap(rateKey, strconv.FormatFloat(prevRate, 'f', -1, 64)))
		common.OptionMap, common.QuotaPerUnit, common.RedisEnabled = prevOptions, prevUnit, prevRedis
		DB, LOG_DB = prev, prevLog
		common.SetDatabaseTypes(prevType, prevLogType)
		initCol()
		assert.NoError(t, pool.Close())
	})
	versionQuery := "SELECT version()"
	if dialect == "sqlite" {
		versionQuery = "SELECT sqlite_version()"
	}
	var version string
	require.NoError(t, db.Raw(versionQuery).Scan(&version).Error)
	t.Logf("%s %s", dialect, version)

	member := User{Password: "fixture-disabled-login", Username: uuid.NewString()[:16], AffCode: uuid.NewString()[:8], Role: common.RoleCommonUser, Quota: 850, UsedQuota: 1605}
	topup := TopUp{Amount: 20, Money: 10.125, PaymentProvider: PaymentProviderEpay, PaymentMethod: "alipay", Status: common.TopUpStatusSuccess, TradeNo: uuid.NewString()}
	upgrade := os.Getenv("INVOICE_MATRIX_UPGRADE") == "1"
	if upgrade {
		require.True(t, db.Migrator().HasTable(&TopUp{}), "release schema required")
		require.False(t, db.Migrator().HasTable(&InvoiceApplication{}), "release schema already upgraded")
		// Only write columns known to the release so newer unrelated user fields
		// in this fork are not required for the legacy fixture.
		require.NoError(t, db.Select("Username", "Password", "AffCode", "Role", "Quota", "UsedQuota").Create(&member).Error)
		topup.UserId = member.Id
		require.NoError(t, db.Select("UserId", "Amount", "Money", "PaymentProvider", "PaymentMethod", "Status", "TradeNo").Create(&topup).Error)
	}
	require.NoError(t, migrateDB())
	if !upgrade {
		require.NoError(t, db.Create(&member).Error)
		topup.UserId = member.Id
		require.NoError(t, db.Create(&topup).Error)
	}
	require.NoError(t, updateOptionMap(rateKey, "7"))
	admin := User{Username: uuid.NewString()[:16], AffCode: uuid.NewString()[:8], Role: common.RoleAdminUser}
	require.NoError(t, db.Create(&admin).Error)
	for _, provider := range []string{PaymentProviderStripe, PaymentProviderCreem, PaymentProviderWaffo, PaymentProviderWaffoPancake, "", PaymentProviderEpay} {
		row := TopUp{Amount: 2, Money: 90, UserId: member.Id, TradeNo: uuid.NewString(), PaymentProvider: provider, Status: common.TopUpStatusSuccess}
		if provider == PaymentProviderEpay {
			sub := SubscriptionOrder{UserId: member.Id, TradeNo: row.TradeNo, Money: 90}
			require.NoError(t, db.Create(&sub).Error)
		}
		require.NoError(t, db.Create(&row).Error)
	}
	pending := TopUp{UserId: member.Id, Amount: 20, Money: 100, TradeNo: uuid.NewString(), PaymentProvider: PaymentProviderEpay, Status: common.TopUpStatusPending}
	require.NoError(t, db.Create(&pending).Error)
	_, err = AdjustUserQuota(member.Id, admin.Id, admin.Role, "add", 100)
	require.NoError(t, err)
	require.NoError(t, updateOptionMap(rateKey, "8"))
	require.NoError(t, updateOptionMap("QuotaPerUnit", "200"))
	_, err = AdjustUserQuota(member.Id, admin.Id, admin.Role, "subtract", 50)
	require.NoError(t, err)
	_, err = AdjustUserQuota(member.Id, admin.Id, admin.Role, "override", 950)
	require.NoError(t, err)
	_, err = AdjustUserQuota(member.Id, admin.Id, admin.Role, "override", 950)
	require.NoError(t, err)
	credits, count, err := ListInvoiceAdjustments(member.Id, 0, 10)
	require.NoError(t, err)
	require.EqualValues(t, 3, count)
	require.Len(t, credits, 3)
	assert.EqualValues(t, 100, credits[2].QuotaPerUSD)
	assert.EqualValues(t, 7, credits[2].CNYPerUSD)
	assert.EqualValues(t, 700, credits[2].AmountCents)
	assert.EqualValues(t, 200, credits[1].QuotaPerUSD)
	assert.EqualValues(t, 8, credits[1].CNYPerUSD)
	assert.EqualValues(t, -200, credits[1].AmountCents)
	assert.EqualValues(t, 200, credits[0].AmountCents)
	assert.Equal(t, admin.Id, credits[0].AdminID)
	// At 0.7 cents per quota unit, rounding each operation separately would
	// leave 1 cent after two small top-ups and one exact reversal.
	require.NoError(t, updateOptionMap(rateKey, "7"))
	require.NoError(t, updateOptionMap("QuotaPerUnit", "1000"))
	for _, mode := range []string{"add", "add", "subtract"} {
		value := 1
		if mode == "subtract" {
			value = 2
		}
		_, err := AdjustUserQuota(member.Id, admin.Id, admin.Role, mode, value)
		require.NoError(t, err)
	}

	require.NoError(t, updateOptionMap(rateKey, "1e20"))
	_, err = AdjustUserQuota(member.Id, admin.Id, admin.Role, "add", 100)
	require.ErrorIs(t, err, ErrWalletQuotaLimitExceeded)
	var unchanged User
	require.NoError(t, db.Select("quota").First(&unchanged, member.Id).Error)
	assert.Equal(t, 950, unchanged.Quota, "an unrepresentable invoice conversion rolls back the wallet change")
	require.NoError(t, updateOptionMap(rateKey, "7"))

	// Set a distinct display rate. Historical consumption of 1605 units at 1000
	// units/USD and 7 CNY/USD is 11.235 CNY, or 1124 cents; recharges total 1712.
	require.NoError(t, updateOptionMap("USDExchangeRate", "11"))
	require.NoError(t, AddInvoiceAdjustment(member.Id, admin.Id, -200, "Previously issued"))
	sum, err := GetInvoiceSummary(member.Id)
	require.NoError(t, err)
	require.Equal(t, InvoiceSummary{ConsumedCents: 1124, PaidCents: 1012, ManualCents: 700, AdjustmentCents: -200, AvailableCents: 924}, sum)
	appInput := InvoiceApplicationInput{AmountCents: 924, ExpectedDate: "2027-01-02", Contact: "test", Details: "Title", Files: []InvoiceFileInput{{Name: "title.png", MIME: "image/png", Data: []byte("billing details")}}}

	// Invoice corrections may change the available amount, but cannot unlock applications.
	require.NoError(t, UpdateOption(minimumKey, "17.13"))
	require.Error(t, UpdateOption(minimumKey, "0.001"))
	require.NoError(t, AddInvoiceAdjustment(member.Id, admin.Id, 5000, "Verified correction"))
	sum, err = GetInvoiceSummary(member.Id)
	require.NoError(t, err)
	assert.EqualValues(t, 1, sum.RechargeShortfallCents)
	assert.EqualValues(t, 1713, sum.MinimumRechargeCents)
	_, err = CreateInvoiceApplication(member.Id, appInput)
	require.ErrorIs(t, err, ErrInvoiceMinimumRecharge)
	require.NoError(t, AddInvoiceAdjustment(member.Id, admin.Id, -5000, "Reverse test correction"))
	require.NoError(t, updateOptionMap(minimumKey, "17.12"))
	start := make(chan struct{})
	var errors [2]error
	var apps [2]*InvoiceApplication
	var workers sync.WaitGroup
	for i := range apps {
		workers.Go(func() { <-start; apps[i], errors[i] = CreateInvoiceApplication(member.Id, appInput) })
	}
	close(start)
	workers.Wait()
	var app *InvoiceApplication
	for i := range apps {
		if errors[i] == nil {
			require.Nil(t, app, "only one request may reserve the balance")
			app = apps[i]
		} else {
			require.ErrorIs(t, errors[i], ErrInvoiceLimit)
		}
	}
	require.NotNil(t, app)
	sum, err = GetInvoiceSummary(member.Id)
	require.NoError(t, err)
	assert.EqualValues(t, 924, sum.ReservedCents)
	assert.Zero(t, sum.AvailableCents)
	require.Len(t, app.Attachments, 1)
	metadata := app.Attachments[0]
	assert.Empty(t, metadata.Data)
	_, err = GetInvoiceFile(app.ID, metadata.ID, admin.Id)
	require.ErrorIs(t, err, ErrInvoiceNotFound)
	_, err = GetInvoiceFile(app.ID+1, metadata.ID, member.Id)
	require.ErrorIs(t, err, ErrInvoiceNotFound)
	_, err = GetInvoiceApplication(app.ID, admin.Id)
	require.ErrorIs(t, err, ErrInvoiceNotFound)
	receipt := InvoiceFileInput{Name: "invoice.pdf", MIME: "application/pdf", Data: bytes.Repeat([]byte("i"), 96<<10)}
	_, err = ReviewInvoiceApplication(app.ID, admin.Id, InvoiceReviewInput{Status: InvoiceIssued})
	require.ErrorIs(t, err, ErrInvoiceInvalid)
	_, err = ReviewInvoiceApplication(app.ID, admin.Id, InvoiceReviewInput{Status: InvoiceProcessing})
	require.NoError(t, err)
	require.NoError(t, AddInvoiceAdjustment(member.Id, admin.Id, -10, "Refund"))
	_, err = ReviewInvoiceApplication(app.ID, admin.Id, InvoiceReviewInput{Status: InvoiceIssued, Receipt: &receipt})
	require.ErrorIs(t, err, ErrInvoiceLimit)
	_, err = ReviewInvoiceApplication(app.ID, admin.Id, InvoiceReviewInput{Status: InvoiceRejected, Note: "Refund changed allowance"})
	require.NoError(t, err)
	sum, err = GetInvoiceSummary(member.Id)
	require.NoError(t, err)
	require.EqualValues(t, 914, sum.AvailableCents)
	assert.Zero(t, sum.ReservedCents)
	appInput.AmountCents = 914
	second, err := CreateInvoiceApplication(member.Id, appInput)
	require.NoError(t, err)
	// Raising the minimum only blocks new applications. Existing requests can still be issued and downloaded.
	require.NoError(t, updateOptionMap(minimumKey, "17.22"))
	second, err = ReviewInvoiceApplication(second.ID, admin.Id, InvoiceReviewInput{Status: InvoiceIssued, Receipt: &receipt})
	require.NoError(t, err)
	require.Len(t, second.Attachments, 2)
	id := second.Attachments[1].ID
	_, err = ReviewInvoiceApplication(second.ID, admin.Id, InvoiceReviewInput{Status: InvoiceRejected, Note: "example"})
	require.ErrorIs(t, err, ErrInvoiceState)
	require.NoError(t, migrateDB())
	f, err := GetInvoiceFile(second.ID, id, member.Id)
	require.NoError(t, err)
	assert.Equal(t, receipt.Data, f.Data)
	sum, err = GetInvoiceSummary(member.Id)
	require.NoError(t, err)
	assert.Equal(t, InvoiceSummary{ConsumedCents: 1124, PaidCents: 1012, ManualCents: 700, AdjustmentCents: -210, IssuedCents: 914, MinimumRechargeCents: 1722, RechargeShortfallCents: 10}, sum)
	results, n, err := ListInvoiceApplications(member.Id, InvoiceIssued, 0, 10)
	require.NoError(t, err)
	require.EqualValues(t, 1, n)
	require.Len(t, results, 1)
	assert.Equal(t, second.ID, results[0].ID)
	require.Len(t, results[0].Attachments, 2)
	assert.Empty(t, results[0].Attachments[1].Data)
	// A new rate revalues lifetime usage but never changes an issued invoice.
	t.Run("revalue consumption without revaluing invoice records", func(t *testing.T) {
		require.NoError(t, updateOptionMap(minimumKey, "0"))
		owner := User{Username: uuid.NewString()[:16], AffCode: uuid.NewString()[:8], UsedQuota: 10000}
		require.NoError(t, db.Create(&owner).Error)
		request, err := CreateInvoiceApplication(owner.Id, InvoiceApplicationInput{AmountCents: 7000, ExpectedDate: "2027-01-02", Contact: "test", Details: "Company"})
		require.NoError(t, err)
		review := InvoiceReviewInput{Status: InvoiceIssued, Receipt: &receipt}
		require.NoError(t, updateOptionMap(rateKey, "6"))
		_, err = ReviewInvoiceApplication(request.ID, admin.Id, review)
		require.ErrorIs(t, err, ErrInvoiceLimit, "the pending ¥70 invoice now exceeds ¥60 of consumption")
		require.NoError(t, updateOptionMap(rateKey, "7"))
		_, err = ReviewInvoiceApplication(request.ID, admin.Id, review)
		require.NoError(t, err)
		require.NoError(t, updateOptionMap(rateKey, "8"))
		summary, err := GetInvoiceSummary(owner.Id)
		require.NoError(t, err)
		assert.Equal(t, InvoiceSummary{ConsumedCents: 8000, IssuedCents: 7000, AvailableCents: 1000}, summary)
	})

	require.NoError(t, db.Select("quota", "used_quota").First(&unchanged, member.Id).Error)
	assert.Equal(t, 950, unchanged.Quota, "applying for or issuing an invoice must not debit the wallet")
	assert.Equal(t, 1605, unchanged.UsedQuota, "issuing an invoice must not consume quota again")
	assert.True(t, db.Migrator().HasIndex(&InvoiceApplication{}, "idx_invoice_user_status"))
	assert.True(t, db.Migrator().HasIndex(&InvoiceAdjustment{}, "idx_invoice_adjust_user_kind"))
	// A fractional wallet order contributes its RMB payment to the minimum,
	// without increasing consumed credit or the invoiceable balance.
	fractional := TopUp{UserId: member.Id, CreditQuota: new(1500), CreditedQuota: 1500, FractionalUnits: new(1.5), Money: 7.25, PaymentProvider: PaymentProviderEpay, Status: common.TopUpStatusSuccess, TradeNo: uuid.NewString()}
	before, err := GetInvoiceSummary(member.Id)
	require.NoError(t, err)
	require.NoError(t, db.Create(&fractional).Error)
	after, err := GetInvoiceSummary(member.Id)
	require.NoError(t, err)
	assert.Equal(t, before.PaidCents+725, after.PaidCents)
	assert.Equal(t, before.AvailableCents, after.AvailableCents)
	t.Run("invoice fees and agreement", func(t *testing.T) {
		const key = operation_setting.InvoicePolicyOptionKey
		defaults, err := operation_setting.ParseInvoicePolicy(previousPolicy)
		require.NoError(t, err)
		assert.False(t, defaults.FeeEnabled)
		assert.False(t, defaults.AgreementEnabled)
		assert.Equal(t, operation_setting.DefaultInvoiceAgreement, defaults.Agreement)
		policy := operation_setting.InvoicePolicy{
			Fees:       operation_setting.InvoiceFeeSchedule{LowerCents: 10000, UpperCents: 50000, FirstFeeCents: 200, SecondFeeCents: 500, RateBPS: 250},
			FeeEnabled: true, AgreementEnabled: true, Agreement: "First version",
		}
		save := func() error {
			raw, err := common.Marshal(policy)
			require.NoError(t, err)
			return UpdateOption(key, string(raw))
		}
		require.NoError(t, updateOptionMap(minimumKey, "0"))
		require.NoError(t, updateOptionMap("QuotaPerUnit", "500000"))
		require.NoError(t, updateOptionMap(rateKey, "7"))
		require.NoError(t, save())
		const balance = 1000000
		owner := User{Username: "fee-" + uuid.NewString()[:8], AffCode: uuid.NewString()[:8], Quota: balance, UsedQuota: 100000000, Role: common.RoleCommonUser}
		require.NoError(t, db.Create(&owner).Error)
		wallet := func() int {
			t.Helper()
			var current User
			require.NoError(t, db.Select("quota", "used_quota").First(&current, owner.Id).Error)
			assert.Equal(t, owner.UsedQuota, current.UsedQuota)
			return current.Quota
		}
		draft := func(cents, fee int64) InvoiceApplicationInput {
			t.Helper()
			quote, err := GetInvoiceSummary(owner.Id)
			require.NoError(t, err)
			require.NotNil(t, quote.Terms)
			return InvoiceApplicationInput{AmountCents: cents, ExpectedFeeCents: fee, ExpectedDate: "2027-01-02", Contact: "invoice fixture", Details: "Company",
				TermsRevision: quote.Terms.Revision, SubmissionID: quote.Terms.SubmissionID, Confirmation: quote.Terms.ConfirmationText}
		}
		input := draft(10000, 500)
		assert.Equal(t, "我已阅读完成并知晓协议内容", input.Confirmation)
		policy.Fees.UpperCents = 10000
		require.Error(t, save())
		policy.Fees.UpperCents = 50000
		policy.Fees.FirstFeeCents = -1
		require.Error(t, save())
		policy.Fees.FirstFeeCents = 200
		policy.Fees.RateBPS = 10001
		require.Error(t, save())
		policy.Fees.RateBPS = 250
		policy.Agreement = " "
		require.Error(t, save())
		policy.Agreement = "First version"
		for _, wrong := range []string{"", input.Confirmation + " ", "已阅读"} {
			bad := input
			bad.Confirmation = wrong
			_, err := CreateInvoiceApplication(owner.Id, bad)
			require.ErrorIs(t, err, ErrInvoiceConfirmation)
		}
		forged := input
		forged.ExpectedFeeCents = 1
		_, err = CreateInvoiceApplication(owner.Id, forged)
		require.ErrorIs(t, err, ErrInvoiceTermsChanged)
		policy.Agreement = "Second version"
		require.NoError(t, save())
		_, err = CreateInvoiceApplication(owner.Id, input)
		require.ErrorIs(t, err, ErrInvoiceTermsChanged)
		broken := draft(10000, 500)
		broken.Files = []InvoiceFileInput{{Name: "broken", MIME: "image/png"}}
		_, err = CreateInvoiceApplication(owner.Id, broken)
		require.ErrorIs(t, err, ErrInvoiceInvalid)
		_, err = CreateInvoiceApplication(owner.Id, draft(70000, 1750))
		require.ErrorIs(t, err, ErrInvoiceFeeBalance)
		assert.Equal(t, balance, wallet())
		var total int64
		require.NoError(t, db.Model(&InvoiceApplication{}).Where("user_id = ?", owner.Id).Count(&total).Error)
		assert.Zero(t, total)

		reject := InvoiceReviewInput{Status: InvoiceRejected, Note: "Incorrect title"}
		t.Run("simultaneous retries debit and refund only once", func(t *testing.T) {
			request := draft(10000, 500) // Enough money and allowance for two applications.
			var results [2]*InvoiceApplication
			var errs [2]error
			var group sync.WaitGroup
			start := make(chan struct{})
			for i := range results {
				group.Go(func() {
					<-start
					results[i], errs[i] = CreateInvoiceApplication(owner.Id, request)
				})
			}
			close(start)
			group.Wait()
			require.ElementsMatch(t, []error{nil, ErrInvoiceDuplicate}, errs[:])
			assert.Equal(t, balance-357143, wallet())
			app := results[0]
			if app == nil {
				app = results[1]
			}
			require.NotNil(t, app)
			start = make(chan struct{})
			for i := range errs {
				group.Go(func() {
					<-start
					_, errs[i] = ReviewInvoiceApplication(app.ID, admin.Id, reject)
				})
			}
			close(start)
			group.Wait()
			require.ElementsMatch(t, []error{nil, ErrInvoiceState}, errs[:])
			assert.Equal(t, balance, wallet())
		})
		for _, tc := range []struct {
			amount, fee int64
			quota       int
		}{
			{9999, 200, 142857}, {10000, 500, 357143}, {50000, 500, 357143},
			{50001, 1250, 892857}, {50020, 1251, 893571},
		} {
			request := draft(tc.amount, tc.fee)
			app, err := CreateInvoiceApplication(owner.Id, request)
			require.NoError(t, err)
			assert.Equal(t, tc.fee, app.FeeCents)
			assert.Equal(t, tc.quota, app.FeeQuota)
			assert.Equal(t, "Second version", app.AcceptedAgreement)
			assert.Equal(t, balance-tc.quota, wallet())
			_, err = CreateInvoiceApplication(owner.Id, request)
			require.ErrorIs(t, err, ErrInvoiceDuplicate)
			if tc.amount == 10000 {
				_, err = ReviewInvoiceApplication(app.ID, admin.Id, InvoiceReviewInput{Status: InvoiceProcessing})
				require.NoError(t, err)
				assert.Equal(t, balance-tc.quota, wallet())
				policy.FeeEnabled, policy.AgreementEnabled = false, false
				require.NoError(t, save())
				require.NoError(t, updateOptionMap(rateKey, "6"))
				require.NoError(t, updateOptionMap("QuotaPerUnit", "1000000"))
			}
			rejected, err := ReviewInvoiceApplication(app.ID, admin.Id, reject)
			require.NoError(t, err)
			assert.Equal(t, "Second version", rejected.AcceptedAgreement)
			_, err = ReviewInvoiceApplication(app.ID, admin.Id, reject)
			require.ErrorIs(t, err, ErrInvoiceState)
			assert.Equal(t, balance, wallet())
			if tc.amount == 10000 {
				policy.FeeEnabled, policy.AgreementEnabled = true, true
				require.NoError(t, save())
				require.NoError(t, updateOptionMap(rateKey, "7"))
				require.NoError(t, updateOptionMap("QuotaPerUnit", "500000"))
			}
		}

		policy.FeeEnabled = false
		require.NoError(t, save())
		free, err := CreateInvoiceApplication(owner.Id, draft(30000, 0))
		require.NoError(t, err)
		assert.Equal(t, "Second version", free.AcceptedAgreement)
		assert.Zero(t, free.FeeQuota)
		assert.Equal(t, balance, wallet())
		policy.FeeEnabled, policy.AgreementEnabled = true, false
		require.NoError(t, save())
		paid := draft(5000, 200)
		assert.Empty(t, paid.Confirmation)
		app, err := CreateInvoiceApplication(owner.Id, paid)
		require.NoError(t, err)
		assert.Empty(t, app.AcceptedAgreement)
		_, err = ReviewInvoiceApplication(app.ID, admin.Id, InvoiceReviewInput{Status: InvoiceIssued, Receipt: &receipt})
		require.NoError(t, err)
		_, err = ReviewInvoiceApplication(app.ID, admin.Id, reject)
		require.ErrorIs(t, err, ErrInvoiceState)
		assert.Equal(t, balance-142857, wallet())
		end, err := GetInvoiceSummary(owner.Id)
		require.NoError(t, err)
		assert.EqualValues(t, 35000, end.ReservedCents+end.IssuedCents)
		assert.Zero(t, end.ManualCents)
		assert.EqualValues(t, 140000, end.ConsumedCents)
		require.NoError(t, AddInvoiceAdjustment(owner.Id, admin.Id, 50000, "Test conversion limit"))
		require.NoError(t, updateOptionMap(rateKey, "1e-20"))
		_, err = CreateInvoiceApplication(owner.Id, draft(5000, 200))
		require.ErrorIs(t, err, ErrInvoiceFeeConversion)
		assert.Equal(t, balance-142857, wallet())
	})
	topup.Id = 0
	assert.Error(t, db.Create(&topup).Error, "original trade number must still be unique")
}
