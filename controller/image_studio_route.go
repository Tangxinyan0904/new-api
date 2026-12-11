package controller

import (
	"errors"
	"net/http"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
)

func IssueImageStudioRouteTicket(c *gin.Context) {
	identity, ok := middleware.GetSessionAuthIdentity(c)
	if !ok || c.GetBool("use_access_token") {
		common.ApiErrorStatus(c, http.StatusForbidden, common.NewMessage("Unauthorized, insufficient privileges"))
		return
	}
	var input service.ImageStudioRouteRequest
	if c.ContentType() != gin.MIMEJSON || common.DecodeJsonBody(http.MaxBytesReader(c.Writer, c.Request.Body, 8<<10), &input) != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid parameters"))
		return
	}
	if !service.IsUserSelectableGroup(common.GetContextKeyString(c, constant.ContextKeyUserGroup), input.Group) {
		common.ApiErrorStatus(c, http.StatusForbidden, common.NewMessage("Unauthorized, insufficient privileges"))
		return
	}
	grant, err := service.IssueImageStudioRouteTicket(identity, input)
	if errors.Is(err, model.ErrAuthFlowInvalid) {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid parameters"))
		return
	}
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Database error, please contact the administrator"))
		return
	}
	common.ApiSuccess(c, grant)
}

func ImageStudioCapabilities(c *gin.Context) {
	confirmation, err := service.CheckImageStudioRoute(c.Request.Context(), c.Request.Host, c.GetHeader("X-Image-Studio-Probe"))
	if err != nil {
		c.Status(http.StatusServiceUnavailable)
		return
	}
	common.ApiSuccess(c, gin.H{"protocol": "image-studio-route-v1", "confirmation": confirmation})
}
