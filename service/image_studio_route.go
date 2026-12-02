package service

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"net/url"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/setting/console_setting"
	"github.com/QuantumNous/new-api/setting/system_setting"
	"gorm.io/gorm"
)

const imageStudioRoutePurpose = "image_studio_route"

type ImageStudioRouteRequest struct {
	BaseURL    string `json:"base_url"`
	Path       string `json:"path"`
	Group      string `json:"group"`
	BodySHA256 string `json:"body_sha256"`
}

type imageStudioRouteGrant struct {
	ImageStudioRouteRequest
	Identity AuthIdentity `json:"identity"`
}

// An address advertised on the key page can receive a grant only for its own
// host. Deployments may strip a configured path prefix at their reverse proxy.
func imageStudioRouteOrigin(base string) string {
	u, err := url.Parse(base)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Hostname() == "" || strings.ContainsAny(base, "\\?#") {
		return ""
	}
	common.OptionMapRWMutex.RLock()
	defer common.OptionMapRWMutex.RUnlock()
	allowed := false
	if console_setting.GetConsoleSetting().ApiInfoEnabled {
		lines := console_setting.GetApiInfo()
		for _, line := range lines {
			if raw, ok := line["url"].(string); ok && strings.TrimSpace(raw) == base {
				allowed = true
				break
			}
		}
		if !allowed && len(lines) != 0 {
			return ""
		}
	}
	if !allowed && base != strings.TrimSpace(system_setting.ServerAddress) {
		return ""
	}
	origin, _ := common.NormalizeOrigin("https://" + u.Host)
	return origin
}

func IssueImageStudioRouteTicket(identity AuthIdentity, input ImageStudioRouteRequest) (string, error) {
	input.BaseURL = strings.TrimSpace(input.BaseURL)
	inputPath, err := url.PathUnescape(input.Path)
	bodyHash, hashErr := hex.DecodeString(input.BodySHA256)
	_, personalToken := model.ParseAccessTokenSessionID(identity.SessionID)
	if personalToken || identity.UserID <= 0 || identity.SessionID == "" || identity.SessionVersion <= 0 || identity.UserAuthVersion <= 0 {
		return "", model.ErrAuthFlowInvalid
	}
	if err != nil || hashErr != nil || len(bodyHash) != sha256.Size ||
		imageStudioRouteOrigin(input.BaseURL) == "" || !strings.Contains(input.Group, "生图") ||
		(inputPath != "/pg/images/generations" && !(strings.HasPrefix(inputPath, "/pg/models/") && strings.HasSuffix(inputPath, ":generateContent"))) {
		return "", model.ErrAuthFlowInvalid
	}
	input.Path = inputPath
	input.BodySHA256 = hex.EncodeToString(bodyHash)
	payload, err := common.Marshal(imageStudioRouteGrant{input, identity})
	if err != nil {
		return "", err
	}
	token, _, err := model.CreateAuthFlow(model.AuthFlowCreate{
		Purpose: imageStudioRoutePurpose, UserId: identity.UserID, SessionId: identity.SessionID,
		Payload: string(payload), ExpiresAt: time.Now().Add(time.Minute),
	})
	return token, err
}

// RedeemImageStudioRouteTicket consumes the exact paid operation once, after
// checking that its browser session is still active. Only the image routers
// accept this credential; other management and relay endpoints use normal auth.
func RedeemImageStudioRouteTicket(ticket, host, requestPath, group string, body []byte) (*model.UserBase, AuthIdentity, error) {
	var user model.User
	var grant imageStudioRouteGrant
	origin, err := common.NormalizeOrigin("https://" + host)
	if err != nil || len(ticket) != base64.RawURLEncoding.EncodedLen(model.AuthFlowTokenBytes) {
		return nil, AuthIdentity{}, model.ErrAuthFlowInvalid
	}
	digest := sha256.Sum256(body)
	_, err = model.ConsumeAuthFlowWithAction(ticket, model.AuthFlowMatch{Purpose: imageStudioRoutePurpose}, func(tx *gorm.DB, flow *model.AuthFlow) error {
		if err := common.UnmarshalJsonStr(flow.Payload, &grant); err != nil {
			return model.ErrAuthFlowInvalid
		}
		if grant.Identity.UserID != flow.UserId || grant.Identity.SessionID != flow.SessionId ||
			imageStudioRouteOrigin(grant.BaseURL) != origin || grant.Path != requestPath || grant.Group != group ||
			grant.BodySHA256 != hex.EncodeToString(digest[:]) {
			return model.ErrAuthFlowInvalid
		}
		if err := model.ValidateAuthSessionWithTx(tx, grant.Identity); err != nil {
			return err
		}
		return tx.First(&user, flow.UserId).Error
	})
	if err != nil {
		return nil, AuthIdentity{}, err
	}
	return user.ToBaseUser(), grant.Identity, nil
}
