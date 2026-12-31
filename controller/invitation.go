package controller

import (
	"errors"
	"net/http"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

const (
	invitationCookie = "__Host-new_api_invitation"
	invitationTTL    = 30 * 24 * time.Hour
)

func invitationToken(c *gin.Context) string {
	if c.Request == nil {
		return ""
	}
	token, _ := c.Cookie(invitationCookie)
	return token
}

func setInvitationCookie(c *gin.Context, token string) {
	maxAge := int(invitationTTL.Seconds())
	if token == "" {
		maxAge = -1
	}
	http.SetCookie(c.Writer, &http.Cookie{
		Name: invitationCookie, Value: token, Path: "/", MaxAge: maxAge,
		HttpOnly: true, Secure: true, SameSite: http.SameSiteLaxMode,
	})
}

func staleInvitation(err error) bool {
	return errors.Is(err, model.ErrAuthFlowInvalid) ||
		errors.Is(err, model.ErrAuthFlowExpired) ||
		errors.Is(err, model.ErrAuthFlowConsumed)
}

// Only return the status and reward policy, never the inviter's identity.
func invitationStatus(c *gin.Context, active bool) {
	common.ApiSuccess(c, gin.H{
		"active":           active,
		"require_approval": active && operation_setting.GetAffiliateSetting().RequireApproval,
	})
}

// RegistrationInvitation handles incoming links and registration status.
// A second visit never changes or extends an active first attribution.
func RegistrationInvitation(c *gin.Context) {
	var request struct {
		Code string `json:"code"`
	}
	if c.Request.Method == http.MethodPost {
		if c.ContentType() != "application/json" || http.NewCrossOriginProtection().Check(c.Request) != nil {
			c.AbortWithStatus(http.StatusForbidden)
			return
		}
		if err := common.DecodeJson(c.Request.Body, &request); err != nil {
			common.ApiErrorT(c, "Invalid parameters")
			return
		}
	}

	if token := invitationToken(c); token != "" {
		flow, err := model.GetAuthFlow(token, model.AuthFlowMatch{Purpose: model.AuthFlowPurposeInvitation})
		if err == nil {
			var inviter int
			inviter, err = model.ActiveInviter(model.DB, flow.UserId, "")
			if err == nil && inviter > 0 {
				invitationStatus(c, true)
				return
			}
		}
		if err != nil && !staleInvitation(err) {
			common.ApiErrorT(c, "Database error, please contact the administrator")
			return
		}
	}

	inviter, err := model.ActiveInviter(model.DB, 0, request.Code)
	if err != nil {
		common.ApiErrorT(c, "Database error, please contact the administrator")
		return
	}
	if inviter == 0 {
		invitationStatus(c, false)
		return
	}
	token, _, err := model.CreateAuthFlow(model.AuthFlowCreate{
		Purpose: model.AuthFlowPurposeInvitation, UserId: inviter, ExpiresAt: time.Now().Add(invitationTTL),
	})
	if err != nil {
		common.ApiErrorT(c, "Database error, please contact the administrator")
		return
	}
	setInvitationCookie(c, token)
	invitationStatus(c, true)
}

// Claim the invitation, insert the user and bind any external identity in one
// transaction. A failed registration leaves the invitation available for retry.
func registerWithInvitation(c *gin.Context, user *model.User, legacyCode string, bind func(*gorm.DB) error) error {
	token := invitationToken(c)
	create := func(tx *gorm.DB, flow *model.AuthFlow) error {
		var inviterID int
		if flow != nil {
			inviterID = flow.UserId
		}
		inviter, err := model.ActiveInviter(tx, inviterID, legacyCode)
		if err != nil {
			return err
		}
		user.InviterId = inviter
		if err := user.InsertWithTx(tx, inviter); err != nil {
			return err
		}
		if bind != nil {
			return bind(tx)
		}
		return nil
	}

	var err error
	if token != "" {
		// A client-supplied code is only for old clients without a cookie.
		legacyCode = ""
		_, err = model.ConsumeAuthFlowWithAction(token, model.AuthFlowMatch{Purpose: model.AuthFlowPurposeInvitation}, create)
	}
	// Stale invitations do not block registration or credit another inviter.
	if token == "" || staleInvitation(err) {
		err = model.DB.Transaction(func(tx *gorm.DB) error { return create(tx, nil) })
	}
	if err != nil {
		return err
	}
	if token != "" {
		setInvitationCookie(c, "")
	}
	if bind != nil {
		user.FinalizeOAuthUserCreation(user.InviterId)
	} else {
		user.FinishInsert(user.InviterId)
	}
	return nil
}
