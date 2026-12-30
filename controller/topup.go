package controller

import (
	"errors"
	"fmt"
	"maps"
	"math"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting"
	"github.com/QuantumNous/new-api/setting/operation_setting"

	"github.com/Calcium-Ion/go-epay/epay"
	"github.com/gin-gonic/gin"
	"github.com/samber/lo"
	"github.com/shopspring/decimal"
)

func GetTopUpInfo(c *gin.Context) {
	complianceConfirmed := operation_setting.IsPaymentComplianceConfirmed()

	// 获取支付方式
	payMethods := slices.Clone(operation_setting.PayMethods)
	stripeMin := minimumTopUp(setting.StripeMinTopUp)
	if !complianceConfirmed {
		payMethods = []map[string]string{}
	}

	// 如果启用了 Stripe 支付，添加到支付方法列表
	if isStripeTopUpEnabled() {
		// 检查是否已经包含 Stripe
		hasStripe := false
		for i, method := range payMethods {
			if method["type"] == model.PaymentMethodStripe {
				configured, err := strconv.ParseInt(method["min_topup"], 10, 64)
				if err != nil || configured < stripeMin {
					payMethods[i] = maps.Clone(method)
					payMethods[i]["min_topup"] = strconv.FormatInt(stripeMin, 10)
				}
				hasStripe = true
				break
			}
		}

		if !hasStripe {
			stripeMethod := map[string]string{
				"name":      "Stripe",
				"type":      "stripe",
				"color":     "#635BFF",
				"min_topup": strconv.FormatInt(stripeMin, 10),
			}
			payMethods = append(payMethods, stripeMethod)
		}
	}

	// Waffo Pancake is displayed above the standard Waffo gateway.
	enableWaffoPancake := isWaffoPancakeTopUpEnabled()
	if enableWaffoPancake {
		hasWaffoPancake := false
		for _, method := range payMethods {
			if method["type"] == model.PaymentMethodWaffoPancake {
				hasWaffoPancake = true
				break
			}
		}

		if !hasWaffoPancake {
			payMethods = append(payMethods, map[string]string{
				"name":      "Waffo Pancake",
				"type":      model.PaymentMethodWaffoPancake,
				"color":     "#F97316",
				"min_topup": strconv.Itoa(setting.WaffoPancakeMinTopUp),
			})
		}
	}

	// 如果启用了 Waffo 支付，添加到支付方法列表
	enableWaffo := isWaffoTopUpEnabled()
	if enableWaffo {
		hasWaffo := false
		for _, method := range payMethods {
			if method["type"] == model.PaymentMethodWaffo {
				hasWaffo = true
				break
			}
		}

		if !hasWaffo {
			waffoMethod := map[string]string{
				"name":      "Waffo (Global Payment)",
				"type":      model.PaymentMethodWaffo,
				"color":     "#3B82F6",
				"min_topup": strconv.Itoa(setting.WaffoMinTopUp),
			}
			payMethods = append(payMethods, waffoMethod)
		}
	}

	data := gin.H{
		"enable_online_topup":              isEpayTopUpEnabled(),
		"enable_stripe_topup":              isStripeTopUpEnabled(),
		"enable_creem_topup":               isCreemTopUpEnabled(),
		"enable_waffo_topup":               enableWaffo,
		"enable_waffo_pancake_topup":       enableWaffoPancake,
		"enable_redemption":                complianceConfirmed,
		"payment_compliance_confirmed":     complianceConfirmed,
		"payment_compliance_terms_version": operation_setting.CurrentComplianceTermsVersion,
		"waffo_pay_methods": func() any {
			if enableWaffo {
				return setting.GetWaffoPayMethods()
			}
			return nil
		}(),
		"creem_products":          setting.CreemProducts,
		"pay_methods":             payMethods,
		"min_topup":               minimumTopUp(operation_setting.MinTopUp),
		"stripe_min_topup":        stripeMin,
		"waffo_min_topup":         setting.WaffoMinTopUp,
		"waffo_pancake_min_topup": setting.WaffoPancakeMinTopUp,
		"amount_options":          operation_setting.GetPaymentSetting().AmountOptions,
		"discount":                operation_setting.GetPaymentSetting().AmountDiscount,
		"topup_link":              common.TopUpLink,
	}
	common.ApiSuccess(c, data)
}

type EpayRequest struct {
	Amount        int64  `json:"amount"`
	PaymentMethod string `json:"payment_method"`
}

type AmountRequest struct {
	Amount int64 `json:"amount"`
}

// Keep the original selection for preset discounts, its value in price
// units for the payment gateway, and the exact integer wallet credit.
type topUpQuantity struct {
	requested      int64
	units          decimal.Decimal
	unroundedQuota decimal.Decimal
	quota          int
}

// Stripe applies its group ratio before the final wallet credit can be rounded.
func unroundedTopUpQuantity(amount int64) (topUpQuantity, error) {
	if amount <= 0 || !(common.QuotaPerUnit > 0) || math.IsInf(common.QuotaPerUnit, 0) {
		return topUpQuantity{}, common.NewMessage("Invalid top-up amount")
	}
	rate := decimal.NewFromFloat(common.QuotaPerUnit)
	units := decimal.NewFromInt(amount)
	credit := units.Mul(rate)
	if operation_setting.GetQuotaDisplayType() == operation_setting.QuotaDisplayTypeTokens {
		credit = units
		units = credit.Div(rate)
	}
	return topUpQuantity{requested: amount, units: units, unroundedQuota: credit}, nil
}

func parseTopUpQuantity(amount int64) (topUpQuantity, error) {
	q, err := unroundedTopUpQuantity(amount)
	if err != nil {
		return topUpQuantity{}, err
	}
	quota, err := common.WalletQuotaFromDecimalStrict(q.unroundedQuota)
	if err != nil {
		maximum := decimal.NewFromInt(common.MaxWalletQuota)
		if operation_setting.GetQuotaDisplayType() != operation_setting.QuotaDisplayTypeTokens {
			maximum = maximum.Div(decimal.NewFromFloat(common.QuotaPerUnit)).Floor()
		}
		return topUpQuantity{}, common.NewMessage("Top-up amount cannot exceed {{max}}", map[string]any{"max": maximum.IntPart()})
	}
	if quota <= 0 {
		return topUpQuantity{}, common.NewMessage("Invalid top-up amount")
	}
	q.quota = quota
	return q, nil
}

// A pre-upgrade writer cannot represent fractional units. Leave its amount
// zero so it refuses fulfillment instead of silently crediting a partial order.
func (q topUpQuantity) wholeUnits() int64 {
	if !q.units.IsInteger() || q.units.GreaterThan(decimal.NewFromInt(math.MaxInt64)) {
		return 0
	}
	return q.units.IntPart()
}

// Build the pending order from the same quantity used to quote the payment.
func (q topUpQuantity) pendingOrder(userID int, tradeNo, provider, method string, money float64) *model.TopUp {
	order := &model.TopUp{
		UserId:          userID,
		TradeNo:         tradeNo,
		PaymentProvider: provider,
		PaymentMethod:   method,
		Money:           money,
		Amount:          q.wholeUnits(),
		CreditQuota:     &q.quota,
		CreateTime:      time.Now().Unix(),
		Status:          common.TopUpStatusPending,
	}
	if order.Amount == 0 {
		order.FractionalUnits = new(q.units.InexactFloat64())
	}
	return order
}

// Stripe also applies the group ratio to wallet credit. Read the ratio once
// so a settings change cannot give the two sides of a quote different rates.
func (q topUpQuantity) paymentTerms(unitPrice float64, group string) (groupRatio, total decimal.Decimal) {
	ratio := common.GetTopupGroupRatio(group)
	if ratio == 0 {
		ratio = 1
	}
	discount := operation_setting.GetPaymentSetting().AmountDiscount[int(q.requested)]
	if discount <= 0 {
		discount = 1
	}
	for _, value := range []float64{unitPrice, ratio, discount} {
		if !(value > 0) || math.IsInf(value, 0) {
			return decimal.Zero, decimal.Zero
		}
	}
	groupRatio = decimal.NewFromFloat(ratio)
	total = q.units.Mul(decimal.NewFromFloat(unitPrice)).Mul(groupRatio).Mul(decimal.NewFromFloat(discount))
	return groupRatio, total
}

func (q topUpQuantity) payMoney(unitPrice float64, group string) float64 {
	_, total := q.paymentTerms(unitPrice, group)
	money := total.InexactFloat64()
	if math.IsInf(money, 0) {
		return 0
	}
	return money
}

// Epay and Stripe configure minima in price units. Waffo and Pancake
// already store the minimum in the request unit, including raw tokens.
func minimumTopUp(minTopup int) int64 {
	if !(common.QuotaPerUnit > 0) || math.IsInf(common.QuotaPerUnit, 0) {
		return common.MaxWalletQuota
	}
	if operation_setting.GetQuotaDisplayType() == operation_setting.QuotaDisplayTypeTokens {
		dMinTopup := decimal.NewFromInt(int64(minTopup))
		dQuotaPerUnit := decimal.NewFromFloat(common.QuotaPerUnit)
		quota, err := common.WalletQuotaFromDecimalStrict(dMinTopup.Mul(dQuotaPerUnit).Ceil())
		if err != nil {
			return common.MaxWalletQuota
		}
		minTopup = quota
	}
	return int64(minTopup)
}

func validateCreditedQuota(quota decimal.Decimal) (int, error) {
	value, err := common.WalletQuotaFromDecimalStrict(quota)
	if err != nil {
		return 0, common.NewMessage("Top-up quota exceeds the range the system can represent")
	}
	if value <= 0 {
		return 0, common.NewMessage("Top-up quota must be greater than 0")
	}
	return value, nil
}

// paymentError answers payment endpoints in their {"message": "error",
// "data": text} shape. When err is or wraps a *common.Message, the response
// also carries message_key and message_params for the web console.
func paymentError(c *gin.Context, err error) {
	err = common.PublicError(err)
	body := gin.H{"message": "error", "data": err.Error()}
	var message *common.Message
	if errors.As(err, &message) {
		maps.Copy(body, message.Fields())
	}
	c.JSON(http.StatusOK, body)
}

// orderCreationMessage preserves client-facing refusals (including the order
// limit) while keeping storage and driver errors out of checkout responses.
func orderCreationMessage(err error) *common.Message {
	var message *common.Message
	if errors.As(err, &message) {
		return message
	}
	return common.NewMessage("Failed to create order")
}

func rejectInvalidCreditedQuota(c *gin.Context, userId int, quota decimal.Decimal) bool {
	creditedQuota, err := validateCreditedQuota(quota)
	if err == nil {
		err = model.ValidateTopUpQuotaCapacity(userId, creditedQuota)
	}
	if err != nil {
		paymentError(c, err)
		return true
	}
	return false
}

func checkedTopUpQuantity(c *gin.Context, userID int, amount, minimum int64) (topUpQuantity, bool) {
	if amount < minimum {
		paymentError(c, common.NewMessage("Top-up amount cannot be less than {{min}}", map[string]any{"min": minimum}))
		return topUpQuantity{}, false
	}
	q, err := parseTopUpQuantity(amount)
	if err == nil {
		err = model.ValidateTopUpQuotaCapacity(userID, q.quota)
	}
	if err != nil {
		paymentError(c, err)
		return topUpQuantity{}, false
	}
	return q, true
}

func RequestEpay(c *gin.Context) {
	var req EpayRequest
	err := c.ShouldBindJSON(&req)
	if err != nil {
		paymentError(c, common.NewMessage("Invalid parameters"))
		return
	}
	id := c.GetInt("id")
	quantity, ok := checkedTopUpQuantity(c, id, req.Amount, minimumTopUp(operation_setting.MinTopUp))
	if !ok {
		return
	}

	group, err := model.GetUserGroup(id, true)
	if err != nil {
		paymentError(c, common.NewMessage("Failed to get the user group"))
		return
	}
	payMoney := quantity.payMoney(operation_setting.Price, group)
	if payMoney < 0.01 {
		paymentError(c, common.NewMessage("Payment amount is too low"))
		return
	}

	if !operation_setting.ContainsPayMethod(req.PaymentMethod) {
		paymentError(c, common.NewMessage("Payment method does not exist"))
		return
	}

	callBackAddress := service.GetCallbackAddress()
	returnUrl, _ := url.Parse(paymentReturnPath("/usage-logs"))
	notifyUrl, _ := url.Parse(callBackAddress + "/api/user/epay/notify")
	tradeNo := fmt.Sprintf("%s%d", common.GetRandomString(6), time.Now().Unix())
	tradeNo = fmt.Sprintf("USR%dNO%s", id, tradeNo)
	client := epayClientForGateway(operation_setting.EpayGatewayOf(req.PaymentMethod))
	if client == nil {
		paymentError(c, common.NewMessage("Payment information has not been configured by administrator"))
		return
	}
	uri, params, err := client.Purchase(&epay.PurchaseArgs{
		Type:           req.PaymentMethod,
		ServiceTradeNo: tradeNo,
		Name:           fmt.Sprintf("TUC%d", req.Amount),
		Money:          strconv.FormatFloat(payMoney, 'f', 2, 64),
		Device:         epay.PC,
		NotifyUrl:      notifyUrl,
		ReturnUrl:      returnUrl,
	})
	if err != nil {
		logger.LogError(c.Request.Context(), common.LogText("Epay failed to start payment user_id=%d trade_no=%s payment_method=%s amount=%d error=%q", id, tradeNo, req.PaymentMethod, req.Amount, err.Error()))
		paymentError(c, common.NewMessage("Failed to start payment"))
		return
	}
	topUp := quantity.pendingOrder(id, tradeNo, model.PaymentProviderEpay, req.PaymentMethod, payMoney)
	err = topUp.Insert()
	if err != nil {
		logger.LogError(c.Request.Context(), common.LogText("Epay failed to create top-up order user_id=%d trade_no=%s payment_method=%s amount=%d error=%q", id, tradeNo, req.PaymentMethod, req.Amount, err.Error()))
		paymentError(c, orderCreationMessage(err))
		return
	}
	logger.LogInfo(c.Request.Context(), common.LogText("Epay top-up order created user_id=%d trade_no=%s payment_method=%s amount=%d money=%.2f", id, tradeNo, req.PaymentMethod, req.Amount, payMoney))
	c.JSON(http.StatusOK, gin.H{"message": "success", "data": params, "url": uri})
}

// tradeNo lock
var orderLocks sync.Map
var createLock sync.Mutex

// refCountedMutex 带引用计数的互斥锁，确保最后一个使用者才从 map 中删除
type refCountedMutex struct {
	mu       sync.Mutex
	refCount int
}

// LockOrder 尝试对给定订单号加锁
func LockOrder(tradeNo string) {
	createLock.Lock()
	var rcm *refCountedMutex
	if v, ok := orderLocks.Load(tradeNo); ok {
		rcm = v.(*refCountedMutex)
	} else {
		rcm = &refCountedMutex{}
		orderLocks.Store(tradeNo, rcm)
	}
	rcm.refCount++
	createLock.Unlock()
	rcm.mu.Lock()
}

// UnlockOrder 释放给定订单号的锁
func UnlockOrder(tradeNo string) {
	v, ok := orderLocks.Load(tradeNo)
	if !ok {
		return
	}
	rcm := v.(*refCountedMutex)
	rcm.mu.Unlock()

	createLock.Lock()
	rcm.refCount--
	if rcm.refCount == 0 {
		orderLocks.Delete(tradeNo)
	}
	createLock.Unlock()
}

func EpayNotify(c *gin.Context) {
	if !isEpayWebhookEnabled() {
		logger.LogWarn(c.Request.Context(), common.LogText("Epay webhook rejected reason=webhook_disabled path=%q client_ip=%s", c.Request.URL.Path, c.ClientIP()))
		_, _ = c.Writer.Write([]byte("fail"))
		return
	}

	params := epayCallbackParams(c.Request)
	if len(params) == 0 {
		logger.LogWarn(c.Request.Context(), common.LogText("Epay webhook params are empty path=%q client_ip=%s", c.Request.URL.Path, c.ClientIP()))
		_, _ = c.Writer.Write([]byte("fail"))
		return
	}
	verifyInfo, signedBy := verifyEpayCallback(params)
	if len(signedBy) == 0 {
		if _, writeErr := c.Writer.Write([]byte("fail")); writeErr != nil {
			logger.LogError(c.Request.Context(), common.LogText("Epay webhook failed to write response path=%q client_ip=%s error=%q", c.Request.URL.Path, c.ClientIP(), writeErr.Error()))
		}
		logger.LogWarn(c.Request.Context(), common.LogText("Epay webhook signature verification failed path=%q client_ip=%s verify_status=false", c.Request.URL.Path, c.ClientIP()))
		return
	}
	logger.LogInfo(c.Request.Context(), common.LogText("Epay webhook signature verified trade_no=%s callback_type=%s trade_status=%s client_ip=%s", verifyInfo.ServiceTradeNo, verifyInfo.Type, verifyInfo.TradeStatus, c.ClientIP()))

	if verifyInfo.TradeStatus == epay.StatusTradeSuccess {
		// 进程内锁只是优化；重复/并发回调的正确性由 RechargeEpay 的
		// 数据库行锁 + 事务内状态校验保证（多实例部署下同样安全）。
		LockOrder(verifyInfo.ServiceTradeNo)
		defer UnlockOrder(verifyInfo.ServiceTradeNo)
		// Settle only when the gateway that signed the callback serves the
		// order; a missing order fails closed.
		topUp := model.GetTopUpByTradeNo(verifyInfo.ServiceTradeNo)
		if topUp == nil || !epayCallbackFromOrderGateway(topUp.PaymentMethod, signedBy) {
			if topUp == nil {
				logger.LogWarn(c.Request.Context(), common.LogText("Epay callback order not found trade_no=%s callback_type=%s client_ip=%s", verifyInfo.ServiceTradeNo, verifyInfo.Type, c.ClientIP()))
			} else {
				logger.LogWarn(c.Request.Context(), common.LogText("Epay callback signed by another gateway trade_no=%s payment_method=%s client_ip=%s", verifyInfo.ServiceTradeNo, topUp.PaymentMethod, c.ClientIP()))
			}
			if _, writeErr := c.Writer.Write([]byte("fail")); writeErr != nil {
				logger.LogError(c.Request.Context(), common.LogText("Epay webhook failed to write response trade_no=%s client_ip=%s error=%q", verifyInfo.ServiceTradeNo, c.ClientIP(), writeErr.Error()))
			}
			return
		}
		alreadyDone, err := model.RechargeEpay(verifyInfo.ServiceTradeNo, verifyInfo.Type, c.ClientIP())
		if err != nil {
			switch {
			case errors.Is(err, model.ErrTopUpNotFound):
				logger.LogWarn(c.Request.Context(), common.LogText("Epay callback order not found trade_no=%s callback_type=%s client_ip=%s", verifyInfo.ServiceTradeNo, verifyInfo.Type, c.ClientIP()))
			case errors.Is(err, model.ErrPaymentMethodMismatch):
				logger.LogWarn(c.Request.Context(), common.LogText("Epay order payment gateway mismatch trade_no=%s callback_type=%s client_ip=%s", verifyInfo.ServiceTradeNo, verifyInfo.Type, c.ClientIP()))
			case errors.Is(err, model.ErrTopUpStatusInvalid):
				logger.LogWarn(c.Request.Context(), common.LogText("Epay order status invalid trade_no=%s callback_type=%s client_ip=%s", verifyInfo.ServiceTradeNo, verifyInfo.Type, c.ClientIP()))
			default:
				logger.LogError(c.Request.Context(), common.LogText("Epay top-up processing failed trade_no=%s client_ip=%s error=%q", verifyInfo.ServiceTradeNo, c.ClientIP(), err.Error()))
			}
			if _, writeErr := c.Writer.Write([]byte("fail")); writeErr != nil {
				logger.LogError(c.Request.Context(), common.LogText("Epay webhook failed to write response trade_no=%s client_ip=%s error=%q", verifyInfo.ServiceTradeNo, c.ClientIP(), writeErr.Error()))
			}
			return
		}
		if alreadyDone {
			logger.LogInfo(c.Request.Context(), common.LogText("Epay duplicate callback ignored trade_no=%s callback_type=%s client_ip=%s", verifyInfo.ServiceTradeNo, verifyInfo.Type, c.ClientIP()))
		} else {
			logger.LogInfo(c.Request.Context(), common.LogText("Epay top-up succeeded trade_no=%s callback_type=%s client_ip=%s", verifyInfo.ServiceTradeNo, verifyInfo.Type, c.ClientIP()))
		}
	} else {
		logger.LogInfo(c.Request.Context(), common.LogText("Epay webhook ignored event trade_no=%s callback_type=%s trade_status=%s client_ip=%s", verifyInfo.ServiceTradeNo, verifyInfo.Type, verifyInfo.TradeStatus, c.ClientIP()))
	}
	if _, writeErr := c.Writer.Write([]byte("success")); writeErr != nil {
		logger.LogError(c.Request.Context(), common.LogText("Epay webhook failed to write response trade_no=%s client_ip=%s error=%q", verifyInfo.ServiceTradeNo, c.ClientIP(), writeErr.Error()))
	}
}

func RequestAmount(c *gin.Context) {
	var req AmountRequest
	err := c.ShouldBindJSON(&req)
	if err != nil {
		paymentError(c, common.NewMessage("Invalid parameters"))
		return
	}

	id := c.GetInt("id")
	quantity, ok := checkedTopUpQuantity(c, id, req.Amount, minimumTopUp(operation_setting.MinTopUp))
	if !ok {
		return
	}
	group, err := model.GetUserGroup(id, true)
	if err != nil {
		paymentError(c, common.NewMessage("Failed to get the user group"))
		return
	}
	payMoney := quantity.payMoney(operation_setting.Price, group)
	if payMoney < 0.01 {
		paymentError(c, common.NewMessage("Payment amount is too low"))
		return
	}
	c.JSON(http.StatusOK, gin.H{"message": "success", "data": strconv.FormatFloat(payMoney, 'f', 2, 64)})
}

// The history API exposes price units, including fractional token purchases.
type topUpHistoryItem struct {
	*model.TopUp
	Amount      float64 `json:"amount"`
	CreditQuota *int    `json:"credit_quota,omitempty"`
	Money       float64 `json:"money"`
}

func topUpHistory(orders []*model.TopUp) []topUpHistoryItem {
	items := make([]topUpHistoryItem, len(orders))
	for i, order := range orders {
		items[i] = topUpHistoryItem{
			TopUp:       order,
			Amount:      order.PurchasedUnits(),
			CreditQuota: order.CreditQuota,
			Money:       order.PaymentAmount(),
		}
	}
	return items
}

func GetUserTopUps(c *gin.Context) {
	userId := c.GetInt("id")
	pageInfo := common.GetPageQuery(c)
	keyword := c.Query("keyword")

	var (
		topups []*model.TopUp
		total  int64
		err    error
	)
	if keyword != "" {
		topups, total, err = model.SearchUserTopUps(userId, keyword, pageInfo)
	} else {
		topups, total, err = model.GetUserTopUps(userId, pageInfo)
	}
	if err != nil {
		common.ApiError(c, err)
		return
	}

	pageInfo.SetTotal(int(total))
	pageInfo.SetItems(topUpHistory(topups))
	common.ApiSuccess(c, pageInfo)
}

// adminTopUp is an admin list row: the order plus its owner's username.
type adminTopUp struct {
	topUpHistoryItem
	Username string `json:"username"`
}

// GetAllTopUps 管理员获取全平台充值记录
func GetAllTopUps(c *gin.Context) {
	pageInfo := common.GetPageQuery(c)
	filter := model.TopUpFilter{
		Keyword: c.Query("keyword"),
		Status:  c.Query("status"),
		User:    strings.TrimSpace(c.Query("user")),
	}
	switch filter.Status {
	case "", common.TopUpStatusPending, common.TopUpStatusSuccess, common.TopUpStatusFailed, common.TopUpStatusExpired:
	default:
		common.ApiErrorT(c, "Invalid parameters")
		return
	}

	var (
		topups []*model.TopUp
		total  int64
		err    error
	)
	if filter != (model.TopUpFilter{}) {
		topups, total, err = model.SearchAllTopUps(filter, pageInfo)
	} else {
		topups, total, err = model.GetAllTopUps(pageInfo)
	}
	if err != nil {
		common.ApiError(c, err)
		return
	}

	userIds := make([]int, 0, len(topups))
	for _, topUp := range topups {
		userIds = append(userIds, topUp.UserId)
	}
	usernames, err := model.GetUsernamesByIds(lo.Uniq(userIds))
	if err != nil {
		common.ApiError(c, err)
		return
	}
	items := make([]adminTopUp, 0, len(topups))
	for _, topUp := range topUpHistory(topups) {
		items = append(items, adminTopUp{topUpHistoryItem: topUp, Username: usernames[topUp.UserId]})
	}

	pageInfo.SetTotal(int(total))
	pageInfo.SetItems(items)
	common.ApiSuccess(c, pageInfo)
}

type AdminCompleteTopupRequest struct {
	TradeNo string `json:"trade_no"`
}

// AdminCompleteTopUp 管理员补单接口
func AdminCompleteTopUp(c *gin.Context) {
	var req AdminCompleteTopupRequest
	if err := c.ShouldBindJSON(&req); err != nil || req.TradeNo == "" {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}

	// 订单级互斥，防止并发补单
	LockOrder(req.TradeNo)
	defer UnlockOrder(req.TradeNo)

	if err := model.ManualCompleteTopUp(req.TradeNo, c.ClientIP()); err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccess(c, nil)
}
