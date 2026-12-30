package controller

import (
	"archive/zip"
	"io"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
)

// The review surface is for an authenticated root console session only.
// An administrative log permission or a scoped access token is insufficient.
func ContentReviewAccess(c *gin.Context) {
	if !canViewRequestReviews(c) {
		common.ApiErrorStatus(c, http.StatusForbidden, common.NewMessage("Unauthorized, insufficient privileges"))
		c.Abort()
		return
	}
	c.Next()
}

func canViewRequestReviews(c *gin.Context) bool {
	_, ok := middleware.GetSessionAuthIdentity(c)
	return ok && c.GetInt("role") == common.RoleRootUser && !c.GetBool("use_access_token")
}

func GetContentReviewSettings(c *gin.Context) {
	common.ApiSuccess(c, service.ContentReviewSettings())
}

func SaveContentReviewSettings(c *gin.Context) {
	var input struct {
		model.ContentReviewSetting
		service.ReviewCredentials
	}
	if common.DecodeJson(http.MaxBytesReader(c.Writer, c.Request.Body, 128<<10), &input) != nil {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	if input.ModelScope == "selected" && len(input.SelectedModels) > 0 {
		// Use the same visible catalog as the model square. Keep existing
		// selections editable even if a model temporarily goes offline.
		groups := service.GetUserUsableGroups(common.GetContextKeyString(c, constant.ContextKeyUserGroup))
		catalog := filterPricingByUsableGroups(model.GetPricing(), groups)
		allowed := make(map[string]bool, len(catalog))
		for _, item := range catalog {
			allowed[item.ModelName] = true
		}
		for _, name := range service.ContentReviewSettings().SelectedModels {
			allowed[name] = true
		}
		for _, name := range input.SelectedModels {
			if !allowed[name] {
				common.ApiErrorT(c, "Choose models from the model catalog.")
				return
			}
		}
	}
	if err := service.SaveContentReviewSetting(input.ContentReviewSetting, input.ReviewCredentials); err != nil {
		common.ApiError(c, err)
		return
	}
	GetContentReviewSettings(c)
}

func GetContentReviewModels(c *gin.Context) {
	var input struct {
		BaseURL string `json:"base_url"`
		service.ReviewCredentials
	}
	if common.DecodeJson(http.MaxBytesReader(c.Writer, c.Request.Body, 16<<10), &input) != nil {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	ids, err := service.ListContentReviewModels(c.Request.Context(), input.BaseURL, input.ReviewCredentials)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccess(c, ids)
}

func GetContentReviewStorage(c *gin.Context) {
	stats, err := service.ContentReviewStorage(c.Request.Context())
	if err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccess(c, stats)
}

func ClearContentReviewStorage(c *gin.Context) {
	var input struct {
		Confirmed bool `json:"confirmed"`
	}
	if common.DecodeJson(http.MaxBytesReader(c.Writer, c.Request.Body, 1024), &input) != nil || !input.Confirmed {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	task, err := service.StartReviewCleanup()
	if err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccess(c, task.ToResponse())
}

func logReviewAccess(c *gin.Context, r *model.ContentReview) {
	model.RecordOperationAuditLog(c.GetInt("id"), c.GetInt("role"), "Viewed a retained request", c.ClientIP(), "generic",
		model.AuditFields{"method": c.Request.Method, "route": c.FullPath(), "request_id": r.RequestID, "user_id": r.UserID},
		&model.AuditAdminInfo{AdminID: c.GetInt("id"), AdminUsername: c.GetString("username"), AdminRole: c.GetInt("role"), AuthMethod: "session"},
		&model.AuditRequestInfo{Method: c.Request.Method, Route: c.FullPath(), Path: c.FullPath(), Status: http.StatusOK, Success: true}, c)
}

func GetReviewResponse(c *gin.Context) {
	r, reply, err := service.ReadContentReviewResponse(c.Param("request_id"))
	if err != nil {
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("This request is unavailable or has expired."))
		return
	}
	logReviewAccess(c, r)
	if strings.HasSuffix(c.FullPath(), "/body") {
		if reply == nil {
			c.Status(http.StatusNotFound)
			return
		}
		serveReviewAttachment(c, "response.bin", reply.Body)
		return
	}
	if reply == nil {
		common.ApiSuccess(c, nil)
		return
	}
	common.ApiSuccess(c, reply.Preview())
}

func GetRequestReview(c *gin.Context) {
	r, body, reason, err := service.ReadContentReview(c.Param("request_id"))
	if err != nil {
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("This request is unavailable or has expired."))
		return
	}
	logReviewAccess(c, r)
	if strings.HasSuffix(c.FullPath(), "/body") {
		serveReviewAttachment(c, "request.bin", body)
		return
	}
	content, err := service.ParseReviewContent(r.MediaType, body)
	if err != nil {
		common.ApiErrorT(c, "Could not read the saved request.")
		return
	}
	if index, exists := c.Params.Get("part"); exists {
		i, err := strconv.Atoi(index)
		if err != nil || i < 0 || i >= len(content.Parts) || content.Parts[i].Data == nil {
			c.Status(http.StatusNotFound)
			return
		}
		part := content.Parts[i]
		serveReviewAttachment(c, part.Name, part.Data)
		return
	}
	// Keep large binaries and inline image data out of the initial dialog.
	// The complete retained body stays available for an explicit read.
	var preview string
	var shown int
	if !strings.HasPrefix(r.MediaType, "multipart/") && utf8.Valid(body) {
		end := min(len(body), 128<<10)
		for end < len(body) && end > 0 && !utf8.RuneStart(body[end]) {
			end--
		}
		shown = end
		preview = string(body[:end])
		if end == len(body) && (strings.Contains(r.MediaType, "json") || r.MediaType == "") {
			if pretty, err := common.IndentJson(body); err == nil {
				preview = string(pretty)
			}
		}
	}
	common.ApiSuccess(c, gin.H{
		"record": r, "reason": reason, "parts": content.Parts, "fields": content.Fields,
		"preview": preview, "has_more": shown < len(body),
	})
}

func DownloadReviewArchive(c *gin.Context) {
	r, request, reply, err := service.ReadContentReviewPair(c.Param("request_id"))
	if err != nil {
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("This request is unavailable or has expired."))
		return
	}
	logReviewAccess(c, r)
	reviewAttachmentHeaders(c, "review.zip")
	if err := writeReviewArchive(c.Writer, r, request, reply); err != nil {
		// A failed download must not append an API error to a partial ZIP.
		c.Abort()
	}
}

// Use fixed entry names and stream the ZIP directly to the client. No
// plaintext archive or uploaded filename ever enters the filesystem.
func writeReviewArchive(dst io.Writer, r *model.ContentReview, request []byte, reply *service.ReviewResponse) error {
	meta, err := common.Marshal(gin.H{
		"request_id": r.RequestID, "request_media_type": r.MediaType,
		"request_bytes": len(request), "response_bytes": len(reply.Body), "response": reply,
	})
	if err != nil {
		return err
	}
	archive := zip.NewWriter(dst)
	for _, file := range []struct {
		name, mediaType string
		body            []byte
	}{
		{"metadata", "application/json", meta},
		{"request", r.MediaType, request},
		{"response", reply.MediaType, reply.Body},
	} {
		suffix := ".bin"
		switch {
		case file.mediaType == "application/json" || strings.HasSuffix(file.mediaType, "+json"):
			suffix = ".json"
		case file.mediaType == "text/event-stream":
			suffix = ".sse"
		case file.mediaType == "text/plain":
			suffix = ".txt"
		}
		entry, err := archive.Create(file.name + suffix)
		if err != nil {
			return err
		}
		if _, err := entry.Write(file.body); err != nil {
			return err
		}
	}
	return archive.Close()
}

func reviewAttachmentHeaders(c *gin.Context, name string) {
	c.Header("Content-Type", "application/octet-stream")
	c.Header("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name}))
	c.Header("X-Content-Type-Options", "nosniff")
	c.Header("Content-Security-Policy", "default-src 'none'; sandbox")
}

func serveReviewAttachment(c *gin.Context, name string, data []byte) {
	reviewAttachmentHeaders(c, name)
	c.Data(http.StatusOK, "application/octet-stream", data)
}

func adminUsageLogPage(c *gin.Context, page *common.PageInfo) ([]*model.Log, int64, error) {
	filter := logFilterFromQuery(c, true)
	root := canViewRequestReviews(c)
	cfg := service.ContentReviewSettings()
	since := cfg.Cutoff(time.Now())
	if c.Query("review_status") == model.ReviewFlagged {
		if !root {
			return nil, 0, common.NewMessage("Unauthorized, insufficient privileges")
		}
		if cfg.ID == 0 {
			return []*model.Log{}, 0, nil
		}
		filter.FlaggedSince = since
	}
	logs, total, err := model.GetAllLogs(filter, page.GetStartIdx(), page.GetPageSize())
	if err == nil && root && cfg.ID != 0 {
		err = model.AttachContentReviewStatus(logs, since, cfg.Revision)
	}
	return logs, total, err
}
