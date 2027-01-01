package controller

import (
	"errors"
	"io"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

type sharedBillingAccountRequest struct {
	Name       string  `json:"name"`
	Kind       string  `json:"kind"`
	PanelURL   string  `json:"panel_url"`
	UsdRate    float64 `json:"usd_rate"`
	ChannelIds []int   `json:"channel_ids"`
	Username   string  `json:"username"`
	Password   string  `json:"password"`
	Version    int64   `json:"version"`
}

func ListUpstreamBillingAccounts(c *gin.Context) {
	result, err := model.GetUpstreamBillingAccounts()
	if err != nil {
		common.ApiErrorT(c, "Could not read upstream billing accounts.")
		return
	}
	common.ApiSuccess(c, result)
}

func CreateUpstreamBillingAccount(c *gin.Context) { saveUpstreamBillingAccount(c, true) }
func UpdateUpstreamBillingAccount(c *gin.Context) { saveUpstreamBillingAccount(c, false) }

func saveUpstreamBillingAccount(c *gin.Context, create bool) {
	var request sharedBillingAccountRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	request.Name = strings.TrimSpace(request.Name)
	if request.Name == "" || utf8.RuneCountInString(request.Name) > 128 || request.ChannelIds == nil || request.Version < 0 || (create && request.Version != 0) {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	if request.Kind != model.UpstreamBillingNewAPI && request.Kind != model.UpstreamBillingSub2API {
		common.ApiErrorT(c, "Unsupported upstream type")
		return
	}
	if !(request.UsdRate > 0 && request.UsdRate <= maxUpstreamUsdRate) {
		common.ApiErrorT(c, "The dollar rate must be greater than 0 and at most {{max}}", map[string]any{"max": maxUpstreamUsdRate})
		return
	}
	panel, err := service.NormalizeBillingPanelURL(request.PanelURL)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	var a model.UpstreamBillingAccount
	if create {
		a.Id = uuid.NewString()
	} else {
		err = model.DB.First(&a, "id = ?", c.Param("id")).Error
		if err != nil {
			writeBillingAccountError(c, err)
			return
		}
		if request.Version != 0 && request.Version != a.Version {
			common.ApiError(c, model.ErrBillingAccountChanged)
			return
		}
	}
	requireLogin := create || a.Kind != request.Kind || a.PanelURL != panel
	previousUserID := a.UpstreamUserId
	a.Name, a.PanelURL, a.Kind, a.UsdRate = request.Name, panel, request.Kind, request.UsdRate
	if requireLogin || request.Username != "" || request.Password != "" {
		if err := service.SetSharedBillingPassword(&a, request.Username, request.Password); err != nil {
			common.ApiError(c, err)
			return
		}
	}
	slices.Sort(request.ChannelIds)
	a.ChannelIds = slices.Compact(request.ChannelIds)
	if len(a.ChannelIds) > 0 && a.ChannelIds[0] <= 0 {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	var channels []*model.Channel
	for ids := range slices.Chunk(a.ChannelIds, 200) {
		var part []*model.Channel
		if err := model.DB.Where("id IN ?", ids).Order("id").Find(&part).Error; err != nil {
			writeBillingAccountError(c, err)
			return
		}
		if len(part) != len(ids) {
			common.ApiErrorT(c, "Channel not found")
			return
		}
		channels = append(channels, part...)
	}
	if err := service.CheckSharedBillingAccount(c.Request.Context(), &a, channels); err != nil {
		common.ApiError(c, err)
		return
	}
	if !create && request.Password == "" && a.UpstreamUserId != previousUserID {
		common.ApiError(c, service.ErrUpstreamPasswordCredentials)
		return
	}
	if err := model.SaveVerifiedUpstreamBillingAccount(&a, channels); err != nil {
		writeBillingAccountError(c, err)
		return
	}
	requestCostCollection()
	recordManageAudit(c, "channel_cost.billing_account.save", map[string]any{"id": a.Id, "kind": a.Kind, "channel_count": len(a.ChannelIds)})
	common.ApiSuccess(c, a)
}

func DeleteUpstreamBillingAccount(c *gin.Context) {
	var req struct {
		Version int64 `json:"version"`
	}
	if c.Request.Body != nil {
		if err := common.DecodeJson(c.Request.Body, &req); err != nil && !errors.Is(err, io.EOF) {
			common.ApiErrorT(c, "Invalid parameters")
			return
		}
	}
	if req.Version < 0 {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	if err := model.DeleteUpstreamBillingAccount(c.Param("id"), req.Version); err != nil {
		writeBillingAccountError(c, err)
		return
	}
	requestCostCollection()
	recordManageAudit(c, "channel_cost.billing_account.delete", map[string]any{"id": c.Param("id")})
	common.ApiSuccess(c, nil)
}

// Driver errors can include row data. Only expected public errors leave this boundary.
func writeBillingAccountError(c *gin.Context, err error) {
	var message *common.Message
	switch {
	case errors.As(err, &message):
		common.ApiError(c, message)
	case errors.Is(err, gorm.ErrRecordNotFound):
		common.ApiErrorT(c, "Upstream billing account not found.")
	default:
		common.ApiErrorT(c, "Could not save the upstream billing account.")
	}
}
