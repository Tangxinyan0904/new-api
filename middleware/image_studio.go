package middleware

import (
	"bytes"
	"encoding/base64"
	"errors"
	"io"
	"net/http"
	"path"
	"slices"
	"strconv"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
)

// Only allowlisted image fields are forwarded from the console. In particular,
// plugin-specific billing overrides, arbitrary tools and remote asset URLs
// cannot pass through an image studio request even on a passthrough channel.
type studioImageRequest struct {
	Model             string  `json:"model" validate:"required"`
	Prompt            string  `json:"prompt" validate:"required"`
	N                 *int    `json:"n,omitempty" validate:"omitempty,min=1,max=10"`
	Size              *string `json:"size,omitempty"`
	Quality           *string `json:"quality,omitempty" validate:"omitempty,oneof=auto standard hd low medium high xhigh max"`
	Style             *string `json:"style,omitempty" validate:"omitempty,oneof=natural vivid"`
	ResponseFormat    *string `json:"response_format,omitempty" validate:"omitempty,oneof=url b64_json"`
	Background        *string `json:"background,omitempty" validate:"omitempty,oneof=auto opaque transparent"`
	Moderation        *string `json:"moderation,omitempty" validate:"omitempty,oneof=auto low"`
	OutputFormat      *string `json:"output_format,omitempty" validate:"omitempty,oneof=png jpeg webp"`
	OutputCompression *int    `json:"output_compression,omitempty" validate:"omitempty,min=0,max=100"`
	Complexity        *string `json:"complexity,omitempty" validate:"omitempty,oneof=low medium high"`
}

type studioGeminiRequest struct {
	Contents []struct {
		Role  *string `json:"role,omitempty" validate:"omitempty,eq=user"`
		Parts []struct {
			Text string `json:"text" validate:"required"`
		} `json:"parts" validate:"len=1,dive"`
	} `json:"contents" validate:"len=1,dive"`
	GenerationConfig struct {
		ResponseModalities []string `json:"responseModalities" validate:"min=1,max=2,dive,oneof=IMAGE TEXT"`
		ImageConfig        *struct {
			AspectRatio *string `json:"aspectRatio,omitempty" validate:"omitempty,oneof=1:1 2:3 3:2 3:4 4:3 4:5 5:4 9:16 16:9 21:9 1:4 4:1 1:8 8:1"`
			ImageSize   *string `json:"imageSize,omitempty" validate:"omitempty,oneof=512 1K 2K 4K"`
		} `json:"imageConfig,omitempty"`
	} `json:"generationConfig"`
}

const SuppliedImageAPIKey = "image_studio_supplied_key"

// Strip the destination credential before any authentication or audit handling.
// Only the image-generation request has access to it; do not put it in a URL.
func ImageStudioSuppliedKeyAuth(c *gin.Context) {
	const header = "X-Image-Studio-API-Key"
	values := c.Request.Header.Values(header)
	c.Request.Header.Del(header)
	if len(values) != 1 || len(values[0]) == 0 || len(values[0]) > 4096 ||
		strings.IndexFunc(values[0], func(r rune) bool { return r < 33 || r > 126 || r == ',' }) >= 0 {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid parameters"))
		c.Abort()
		return
	}
	c.Set(SuppliedImageAPIKey, values[0])
	defer c.Set(SuppliedImageAPIKey, "")
	authHelper(c, common.RoleCommonUser)
}

func validStudioImageSize(size *string) bool {
	if size == nil || *size == "auto" {
		return true
	}
	w, h, ok := strings.Cut(*size, "x")
	if !ok {
		return false
	}
	width, errW := strconv.ParseUint(w, 10, 16)
	height, errH := strconv.ParseUint(h, 10, 16)
	if errW != nil || errH != nil || width == 0 || height == 0 || width%16 != 0 || height%16 != 0 {
		return false
	}
	// Legacy DALL·E also supports small square images. The ordinary image
	// validator applies model-specific constraints after distribution.
	if width == height && (width == 256 || width == 512) {
		return true
	}
	long, short := max(width, height), min(width, height)
	pixels := width * height
	return long <= 3840 && long <= 3*short && pixels >= 655360 && pixels <= 8294400
}

func ParseImageStudioPayload(body io.Reader, modelPath string, format types.RelayFormat) (string, []byte, error) {
	var payload any
	var modelName string
	switch format {
	case types.RelayFormatGemini:
		name, ok := strings.CutSuffix(strings.TrimPrefix(modelPath, "/"), ":generateContent")
		if !ok || name == "." || name == ".." || path.Clean(name) != name || strings.HasPrefix(name, "/") || strings.HasPrefix(name, "../") || strings.ContainsAny(name, ":?#%\\") {
			return "", nil, errors.New("invalid image model path")
		}
		var req studioGeminiRequest
		if err := common.DecodeJsonBody(body, &req); err != nil {
			return "", nil, err
		}
		if !slices.Contains(req.GenerationConfig.ResponseModalities, "IMAGE") {
			return "", nil, errors.New("IMAGE response modality is required")
		}
		modelName, payload = name, &req
	case types.RelayFormatOpenAIImage:
		var req studioImageRequest
		raw, err := io.ReadAll(body)
		if err != nil {
			return "", nil, err
		}
		if err := common.Unmarshal(raw, &req); err != nil {
			return "", nil, err
		}
		if service.OpenDesignModel(req.Model) != "" {
			var design service.OpenDesignImage
			if common.Unmarshal(raw, &design) != nil || design.Validate(0) != nil {
				return "", nil, errors.New("invalid image generation parameters")
			}
			encoded, err := common.Marshal(design)
			return design.Model, encoded, err
		}
		if !validStudioImageSize(req.Size) {
			return "", nil, errors.New("invalid image size")
		}
		modelName, payload = req.Model, &req
	default:
		return "", nil, errors.New("unsupported image protocol")
	}
	if service.IsGeminiStudioModel(modelName) != (format == types.RelayFormatGemini) {
		return "", nil, errors.New("invalid protocol for image model")
	}
	if err := common.Validate.Struct(payload); err != nil {
		return "", nil, errors.New("invalid image generation parameters")
	}
	encoded, err := common.Marshal(payload)
	return modelName, encoded, err
}

// ImageStudioAuth accepts a dashboard session locally or the one-time grant
// issued specifically for this image request on a configured gateway.
func ImageStudioAuth() gin.HandlerFunc {
	return func(c *gin.Context) {
		const ticketHeader = "X-Image-Studio-Ticket"
		tickets := c.Request.Header.Values(ticketHeader)
		if len(tickets) == 0 {
			authHelper(c, common.RoleCommonUser)
			return
		}
		c.Request.Header.Del(ticketHeader)
		if len(tickets) != 1 || len(tickets[0]) != base64.RawURLEncoding.EncodedLen(model.AuthFlowTokenBytes) || c.GetHeader("Authorization") != "" {
			writeDashboardAuthError(c, service.ErrAuthTokenInvalid)
			return
		}
		var limit int64 = 1 << 20
		if c.Request.URL.Path == "/pg/images/edits" {
			// Reject an unknown grant before buffering a large upload. Redemption
			// below still checks the exact bytes, group, destination and session.
			if !service.HasStudioEditGrant(tickets[0], c.Request.Host, c.Query("group")) {
				writeDashboardAuthError(c, service.ErrAuthTokenInvalid)
				return
			}
			limit = service.StudioEditBytes
		}
		reader := http.MaxBytesReader(c.Writer, c.Request.Body, limit)
		body, err := io.ReadAll(reader)
		_ = reader.Close()
		if err != nil {
			common.ApiErrorStatus(c, invalidRequestStatus(err), common.NewMessage("Invalid parameters"))
			c.Abort()
			return
		}
		user, identity, err := service.RedeemImageStudioRouteTicket(tickets[0], c.Request.Host, c.Request.URL.Path, c.Query("group"), body)
		if err != nil || user.Role < common.RoleCommonUser || !validUserInfo(user.Username, user.Role) {
			writeDashboardAuthError(c, service.ErrAuthTokenInvalid)
			return
		}
		setDashboardAuthContext(c, user, identity, false)
		c.Request.Body = io.NopCloser(bytes.NewReader(body))
		c.Next()
	}
}

// PrepareImageStudio runs after authentication and before rate limiting and channel
// selection. It uses a virtual token, exactly as the playground does, with
// the authenticated user's actual funding and the selected group's pricing.
func PrepareImageStudio(format types.RelayFormat) gin.HandlerFunc {
	return func(c *gin.Context) {
		if c.GetBool("use_access_token") || c.GetInt("id") <= 0 {
			abortWithOpenAiMessage(c, http.StatusForbidden, i18n.T(c, i18n.MsgRelayAccessTokenUnsupported))
			return
		}
		query := c.Request.URL.Query()
		if len(query) != 1 || len(query["group"]) != 1 {
			common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid parameters"))
			c.Abort()
			return
		}
		group := query.Get("group")
		if !strings.Contains(group, "生图") || !service.IsUserSelectableGroup(common.GetContextKeyString(c, constant.ContextKeyUserGroup), group) {
			abortWithOpenAiMessage(c, http.StatusForbidden, i18n.T(c, i18n.MsgDistributorGroupAccessDenied))
			return
		}
		edit := c.Request.URL.Path == "/pg/images/edits"
		if (edit && c.ContentType() != gin.MIMEMultipartPOSTForm) || (!edit && c.ContentType() != gin.MIMEJSON) {
			common.ApiErrorStatus(c, http.StatusUnsupportedMediaType, common.NewMessage("Invalid parameters"))
			c.Abort()
			return
		}
		var modelName string
		var body []byte
		var err error
		contentType := gin.MIMEJSON
		if edit {
			var input *service.StudioImageEdit
			input, err = ReadStudioEdit(c)
			if err == nil {
				modelName, body, contentType = input.Model, input.Body, input.ContentType
			}
		} else {
			reader := http.MaxBytesReader(c.Writer, c.Request.Body, 1<<20)
			defer reader.Close()
			modelName, body, err = ParseImageStudioPayload(reader, c.Param("path"), format)
		}
		if err != nil {
			common.ApiErrorStatus(c, invalidRequestStatus(err), common.NewMessage("Invalid parameters"))
			c.Abort()
			return
		}
		if !slices.Contains(model.GetGroupEnabledModels(group), modelName) {
			abortWithOpenAiMessage(c, http.StatusForbidden, i18n.T(c, i18n.MsgDistributorTokenModelForbidden, map[string]any{"Model": modelName}))
			return
		}
		common.SetContextKey(c, constant.ContextKeyUsingGroup, group)
		if err := SetupContextForToken(c, &model.Token{UserId: c.GetInt("id"), Name: "image-studio-" + group, Group: group}); err != nil {
			common.ApiErrorStatus(c, http.StatusInternalServerError, err)
			c.Abort()
			return
		}

		// No browser credentials, cookies or query overrides belong in an
		// upstream request. Leave the original request intact for outer logs.
		original := c.Request
		out := original.Clone(original.Context())
		out.MultipartForm, out.PostForm, out.Form = nil, nil, nil
		out.Header = http.Header{"Content-Type": {contentType}}
		for _, key := range []string{"Accept", "Accept-Language", "User-Agent", "X-Forwarded-For", "X-Real-IP"} {
			if value := original.Header.Get(key); value != "" {
				out.Header.Set(key, value)
			}
		}
		out.URL.Path = "/v1/images/generations"
		if edit {
			out.URL.Path = "/v1/images/edits"
		}
		if format == types.RelayFormatGemini {
			out.URL.Path = "/v1beta/models/" + modelName + ":generateContent"
		}
		out.URL.RawPath, out.URL.RawQuery, out.URL.ForceQuery = "", "", false
		out.RequestURI = out.URL.RequestURI()
		common.CleanupBodyStorage(c)
		c.Set(common.KeyRequestBody, body)
		out.Body = io.NopCloser(bytes.NewReader(body))
		out.ContentLength = int64(len(body))
		c.Request = out
		defer func() {
			if out.MultipartForm != nil {
				_ = out.MultipartForm.RemoveAll()
			}
		}()
		defer func() { c.Request = original }()
		c.Next()
	}
}

func ReadStudioEdit(c *gin.Context) (*service.StudioImageEdit, error) {
	limit := int64(service.StudioEditBytes)
	if constant.MaxRequestBodyMB > 0 {
		limit = min(limit, int64(constant.MaxRequestBodyMB)<<20)
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, limit)
	defer c.Request.Body.Close()
	reader, err := c.Request.MultipartReader()
	if err != nil {
		return nil, err
	}
	return service.ParseStudioImageEdit(reader)
}
