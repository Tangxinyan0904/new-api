package controller

import (
	"strconv"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

func GetActivityWheel(c *gin.Context) {
	userID := c.GetInt("id")
	account, err := model.GetWheelAccount(userID)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	history, err := model.ListWheelDraws(userID)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	config := operation_setting.GetWheelConfig()
	common.ApiSuccess(c, gin.H{
		"enabled":       operation_setting.ActivityActive(config.Enabled, config.StartsAt, config.EndsAt, common.GetTimestamp()),
		"starts_at":     config.StartsAt,
		"ends_at":       config.EndsAt,
		"prizes":        config.Prizes,
		"spins":         account.Spins,
		"progress_usd":  account.ProgressUSD,
		"threshold_usd": operation_setting.WheelThresholdUSD,
		"history":       history,
	})
}

func DrawActivityWheel(c *gin.Context) {
	var req struct {
		Count     int    `json:"count"`
		RequestID string `json:"request_id"`
	}
	if err := common.DecodeJson(c.Request.Body, &req); err != nil || (req.Count != 1 && req.Count != 10 && req.Count != 20) {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	id, err := uuid.Parse(req.RequestID)
	if err != nil || id == uuid.Nil {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	result, created, err := model.DrawWheel(c.GetInt("id"), req.Count, id.String())
	if err != nil {
		common.ApiError(c, err)
		return
	}
	if created && result.TotalQuota > 0 {
		recordUserSecurityAudit(c, result.UserID, "activity.wheel.reward", map[string]any{
			"draw_id": result.ID, "count": result.Count, "quota": result.TotalQuota, "amount": logger.LogQuota(result.TotalQuota),
		})
	}
	common.ApiSuccess(c, result)
}

func AddUserWheelSpins(c *gin.Context) {
	userID, err := strconv.Atoi(c.Param("id"))
	if err != nil || userID <= 0 {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	var req struct {
		Amount    int64  `json:"amount"`
		RequestID string `json:"request_id"`
	}
	if err := common.DecodeJson(c.Request.Body, &req); err != nil || req.Amount <= 0 || req.Amount > 1_000_000 {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	id, err := uuid.Parse(req.RequestID)
	if err != nil || id == uuid.Nil {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	applied, err := model.GrantWheelSpins(userID, c.GetInt("id"), req.Amount, id.String())
	if err != nil {
		common.ApiError(c, err)
		return
	}
	if applied {
		recordManageAuditFor(c, userID, "user.wheel_spins_add", map[string]any{"amount": req.Amount, "request_id": id.String()})
	} else {
		markAuditLogged(c)
	}
	common.ApiSuccess(c, nil)
}

type adminUserWithSpins struct {
	*model.User
	WheelSpins int64 `json:"wheel_spins"`
}

func sendAdminUserPage(c *gin.Context, page *common.PageInfo, users []*model.User, total int64) {
	ids := make([]int, len(users))
	for i, user := range users {
		ids[i] = user.Id
	}
	counts, err := model.WheelSpinCounts(ids)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	rows := make([]adminUserWithSpins, len(users))
	for i, user := range users {
		rows[i] = adminUserWithSpins{User: user, WheelSpins: counts[user.Id]}
	}
	page.SetItems(rows)
	page.SetTotal(int(total))
	common.ApiSuccess(c, page)
}
