package controller

import (
	"bytes"
	"errors"
	"net/http"
	"slices"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
)

type suppliedKeyImageRequest struct {
	BaseURL     string            `json:"base_url"`
	Group       string            `json:"group"`
	Model       string            `json:"model"`
	Request     common.RawMessage `json:"request"`
	contentType string
}

// Validate the console choices before evaluating the group's request limit.
func PrepareImageStudioSuppliedKey(c *gin.Context) {
	if _, ok := middleware.GetSessionAuthIdentity(c); !ok || c.GetBool("use_access_token") {
		common.ApiErrorStatus(c, http.StatusForbidden, common.NewMessage("Unauthorized, insufficient privileges"))
		c.Abort()
		return
	}
	var input suppliedKeyImageRequest
	if c.ContentType() == gin.MIMEMultipartPOSTForm {
		edit, err := middleware.ReadStudioEdit(c)
		if err != nil {
			status := http.StatusBadRequest
			if common.IsRequestBodyTooLargeError(err) {
				status = http.StatusRequestEntityTooLarge
			}
			common.ApiErrorStatus(c, status, common.NewMessage("Invalid parameters"))
			c.Abort()
			return
		}
		input.BaseURL, input.Group, input.Model = edit.BaseURL, edit.Group, edit.Model
		input.Request, input.contentType = edit.Body, edit.ContentType
	} else if c.ContentType() == gin.MIMEJSON {
		reader := http.MaxBytesReader(c.Writer, c.Request.Body, 1<<20)
		defer reader.Close()
		if common.DecodeJsonBody(reader, &input) != nil {
			common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid parameters"))
			c.Abort()
			return
		}
		input.contentType = gin.MIMEJSON
	}
	if input.Model == "" || c.Request.URL.RawQuery != "" {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid parameters"))
		c.Abort()
		return
	}
	if !strings.Contains(input.Group, "生图") || !service.IsUserSelectableGroup(common.GetContextKeyString(c, constant.ContextKeyUserGroup), input.Group) ||
		!slices.Contains(model.GetGroupEnabledModels(input.Group), input.Model) {
		common.ApiErrorStatus(c, http.StatusForbidden, common.NewMessage("Unauthorized, insufficient privileges"))
		c.Abort()
		return
	}
	if input.contentType == gin.MIMEJSON {
		var format types.RelayFormat = types.RelayFormatOpenAIImage
		if service.IsGeminiStudioModel(input.Model) {
			format = types.RelayFormatGemini
		}
		name, body, err := middleware.ParseImageStudioPayload(bytes.NewReader(input.Request), input.Model+":generateContent", format)
		if err != nil || name != input.Model {
			common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid parameters"))
			c.Abort()
			return
		}
		input.Request = body
	}
	c.Set("image_studio_key_input", &input)
	common.SetContextKey(c, constant.ContextKeyTokenGroup, input.Group)
	c.Next()
}

func GenerateImageWithSuppliedKey(c *gin.Context) {
	input := c.MustGet("image_studio_key_input").(*suppliedKeyImageRequest)
	status, images, err := service.ForwardImageStudioKey(c.Request.Context(), input.BaseURL, input.Model, c.GetString(middleware.SuppliedImageAPIKey), input.Request, input.contentType)
	if err != nil {
		var message *common.Message
		if !errors.As(err, &message) {
			message = common.NewMessage("Could not reach the selected image API.")
		}
		common.ApiErrorStatus(c, status, message)
		return
	}
	c.JSON(http.StatusOK, images)
}
