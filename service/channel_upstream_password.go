package service

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/samber/hot"
	"golang.org/x/net/publicsuffix"
	"golang.org/x/sync/singleflight"
)

var (
	ErrUpstreamPasswordCredentials = common.NewMessage("Enter the upstream account and password again.")
	errUpstreamAccountRead         = common.NewMessage("Could not read billing data with this upstream account.")
	errUpstreamSignIn              = common.NewMessage("Upstream sign-in failed or requires interactive verification. Use the original billing method if needed.")
	errUpstreamPasswordTLS         = common.NewMessage("Upstream password login requires HTTPS and certificate verification.")
	billingSessions                = hot.NewHotCache[string, *upstreamBillingSession](hot.LRU, 256).WithTTL(5 * time.Minute).Build()
	billingLoginFlight             singleflight.Group
)

type upstreamLoginCredentials struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

// Bind the encrypted login to the channel, protocol and destination, even if
// the ciphertext is accidentally copied to another billing configuration.
func billingPasswordCipher() (cipher.AEAD, error) {
	if os.Getenv("CRYPTO_SECRET") == "" && os.Getenv("SESSION_SECRET") == "" {
		return nil, common.NewMessage("Set a persistent CRYPTO_SECRET or SESSION_SECRET to save upstream passwords.")
	}
	key := sha256.Sum256([]byte(common.GenerateHMAC("channel upstream billing password v1")))
	block, err := aes.NewCipher(key[:])
	if err != nil {
		return nil, err
	}
	return cipher.NewGCMWithRandomNonce(block)
}

func channelBillingAAD(b model.ChannelUpstreamBilling) string {
	return fmt.Sprintf("%d|%s|%s", b.ChannelId, b.Kind, model.UpstreamAddress(b.BaseURL))
}

func sealBillingLogin(aad, username, password string) (string, error) {
	username = strings.TrimSpace(username)
	if username == "" || password == "" || len(username) > 512 || len(password) > 4096 {
		return "", ErrUpstreamPasswordCredentials
	}
	aead, err := billingPasswordCipher()
	if err != nil {
		return "", err
	}
	data, err := common.Marshal(upstreamLoginCredentials{username, password})
	if err != nil {
		return "", ErrUpstreamPasswordCredentials
	}
	return base64.RawStdEncoding.EncodeToString(aead.Seal(nil, nil, data, []byte(aad))), nil
}

func SetUpstreamBillingPassword(b *model.ChannelUpstreamBilling, username, password string) error {
	ciphertext, err := sealBillingLogin(channelBillingAAD(*b), username, password)
	if err == nil {
		b.AccessToken = ciphertext
	}
	return err
}

type upstreamBillingSession struct {
	// Never share proof of a masked token beyond the authenticated panel session.
	proofMu  sync.Mutex
	proofs   map[int]billingKeyProof
	baseURL  string
	client   http.Client
	token    string
	userID   int
	cacheKey string
	newAPI   bool
	ttl      time.Duration
}

func stopBillingRedirect(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }

func upstreamPasswordSession(ctx context.Context, channel *model.Channel, b model.ChannelUpstreamBilling) (*upstreamBillingSession, error) {
	address := model.UpstreamAddress(channel.GetBaseURL())
	if model.UpstreamAddress(b.BaseURL) != address {
		return nil, ErrUpstreamBaseURLChanged
	}
	u, err := url.Parse(address)
	setting := channel.GetSetting()
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || common.TLSInsecureSkipVerify || setting.TLSInsecureSkipVerify {
		return nil, errUpstreamPasswordTLS
	}
	cacheKey := common.GenerateHMAC(fmt.Sprintf("%d|%s|%s|%s|%s", channel.Id, address, b.Kind, b.AccessToken, setting.Proxy))
	baseClient, err := GetHttpClientWithProxySettings(setting.Proxy, setting)
	if err != nil {
		return nil, errUpstreamSignIn
	}
	return billingLoginSession(ctx, address, b.Provider(), channelBillingAAD(b), b.AccessToken, cacheKey, baseClient)
}

func billingLoginSession(ctx context.Context, address, provider, aad, credential, cacheKey string, baseClient *http.Client) (*upstreamBillingSession, error) {
	if s, ok, _ := billingSessions.Get(cacheKey); ok {
		return s, nil
	}
	v, err, _ := billingLoginFlight.Do(cacheKey, func() (any, error) {
		if s, ok, _ := billingSessions.Get(cacheKey); ok {
			return s, nil
		}
		aead, err := billingPasswordCipher()
		if err != nil {
			return nil, err
		}
		ciphertext, err := base64.RawStdEncoding.DecodeString(credential)
		if err != nil || len(ciphertext) < aead.Overhead() {
			return nil, ErrUpstreamPasswordCredentials
		}
		plain, err := aead.Open(nil, nil, ciphertext, []byte(aad))
		var login upstreamLoginCredentials
		if err != nil || common.Unmarshal(plain, &login) != nil {
			return nil, ErrUpstreamPasswordCredentials
		}
		s := &upstreamBillingSession{baseURL: address, client: *baseClient, cacheKey: cacheKey, newAPI: provider == model.UpstreamBillingNewAPI}
		s.client.CheckRedirect = stopBillingRedirect
		s.client.Jar, _ = cookiejar.New(&cookiejar.Options{PublicSuffixList: publicsuffix.List})
		if err = s.login(ctx, login); err != nil {
			return nil, err
		}
		if s.ttl > 0 {
			billingSessions.SetWithTTL(cacheKey, s, s.ttl)
		}
		return s, nil
	})
	if err != nil {
		return nil, err
	}
	return v.(*upstreamBillingSession), nil
}

// Passwords, session cookies, JWTs and upstream response text stay out of
// browser errors, URL queries, and audit records.
func (s *upstreamBillingSession) jsonRequest(ctx context.Context, path string, payload any, out any) error {
	ctx, cancel := context.WithTimeout(ctx, upstreamCostRequestTimeout)
	defer cancel()
	var data []byte
	var err error
	method := http.MethodGet
	if payload != nil {
		method = http.MethodPost
		data, err = common.Marshal(payload)
		if err != nil {
			return errUpstreamAccountRead
		}
	}
	req, err := http.NewRequestWithContext(ctx, method, s.baseURL+path, bytes.NewReader(data))
	if err != nil {
		return errUpstreamAccountRead
	}
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if s.token != "" {
		req.Header.Set("Authorization", "Bearer "+s.token)
	}
	if s.newAPI && s.userID > 0 {
		req.Header.Set("New-Api-User", strconv.Itoa(s.userID))
	}
	resp, err := s.client.Do(req)
	if err != nil {
		return errUpstreamAccountRead
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		if resp.StatusCode == http.StatusTooManyRequests && path == "/api/token/batch/keys" {
			return errBillingKeyRateLimit
		}
		if resp.StatusCode == http.StatusUnauthorized {
			billingSessions.Delete(s.cacheKey)
		}
		return errUpstreamAccountRead
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, upstreamCostMaxBodyBytes+1))
	if err != nil || len(raw) > upstreamCostMaxBodyBytes || common.Unmarshal(raw, out) != nil {
		return errUpstreamAccountRead
	}
	return nil
}

func (s *upstreamBillingSession) read(ctx context.Context, path string, out any) error {
	return s.jsonRequest(ctx, path, nil, out)
}

func (s *upstreamBillingSession) login(ctx context.Context, login upstreamLoginCredentials) error {
	var answer struct {
		Success bool `json:"success"`
		Code    *int `json:"code"`
		Data    struct {
			User struct {
				ID int `json:"id"`
			} `json:"user"`
			ID                  int    `json:"id"`
			Token               string `json:"access_token"`
			RequireVerification bool   `json:"require_verification"`
			Require2FA          bool   `json:"require_2fa"`
			Requires2FA         bool   `json:"requires_2fa"`
			ExpiresAt           int64  `json:"access_expires_at"`
			ExpiresIn           int64  `json:"expires_in"`
		} `json:"data"`
	}
	path := "/api/v1/auth/login"
	payload := map[string]string{"email": login.Username, "password": login.Password}
	if s.newAPI {
		path = "/api/user/login"
		var err error
		payload, err = s.newAPILoginPayload(ctx, login)
		if err != nil {
			return err
		}
	}
	if err := s.jsonRequest(ctx, path, payload, &answer); err != nil {
		return errUpstreamSignIn
	}
	if answer.Data.RequireVerification || answer.Data.Require2FA || answer.Data.Requires2FA {
		return errUpstreamSignIn
	}
	s.userID, s.token = answer.Data.User.ID, answer.Data.Token
	if s.newAPI {
		if !answer.Success {
			return errUpstreamSignIn
		}
		if s.userID == 0 {
			s.userID = answer.Data.ID
		}
		u, _ := url.Parse(s.baseURL + "/api/user/self")
		if s.token == "" && len(s.client.Jar.Cookies(u)) == 0 {
			return errUpstreamSignIn
		}
	} else if answer.Code == nil || *answer.Code != 0 || s.token == "" {
		return errUpstreamSignIn
	}
	if s.userID <= 0 {
		return errUpstreamSignIn
	}
	// Retain the bearer for repeated reports, but renew before the advertised
	// access expiry. Older cookie-only upstreams may omit an expiry.
	s.ttl = 30 * time.Minute
	if answer.Data.ExpiresAt > 0 {
		s.ttl = min(s.ttl, time.Until(time.Unix(answer.Data.ExpiresAt, 0))-5*time.Second)
	}
	if answer.Data.ExpiresIn > 0 {
		s.ttl = min(s.ttl, time.Duration(min(answer.Data.ExpiresIn, 1805)-5)*time.Second)
	}
	return nil
}

// Follow the upstream's published login-encryption setting; never retry an
// encrypted login in plaintext. Large Unicode passwords use new-api's v2 envelope.
func (s *upstreamBillingSession) newAPILoginPayload(ctx context.Context, login upstreamLoginCredentials) (map[string]string, error) {
	var status struct {
		Success bool `json:"success"`
		Data    struct {
			Encrypted bool `json:"password_login_encryption_enabled"`
		} `json:"data"`
	}
	if err := s.read(ctx, "/api/status", &status); err != nil || !status.Success {
		return nil, errUpstreamSignIn
	}
	if !status.Data.Encrypted {
		return map[string]string{"username": login.Username, "password": login.Password}, nil
	}
	var key struct {
		Success bool `json:"success"`
		Data    struct {
			ID  string `json:"kid"`
			PEM string `json:"public_key"`
		} `json:"data"`
	}
	if err := s.read(ctx, "/api/user/login/encryption-key", &key); err != nil || !key.Success || key.Data.ID == "" {
		return nil, errUpstreamSignIn
	}
	block, _ := pem.Decode([]byte(key.Data.PEM))
	if block == nil {
		return nil, errUpstreamSignIn
	}
	keyValue, err := x509.ParsePKIXPublicKey(block.Bytes)
	publicKey, ok := keyValue.(*rsa.PublicKey)
	if err != nil || !ok || publicKey.N.BitLen() < 2048 || publicKey.N.BitLen() > 8192 {
		return nil, errUpstreamSignIn
	}
	plain := []byte(login.Password)
	var encrypted string
	if len(plain) <= publicKey.Size()-2*sha256.Size-2 {
		blob, err := rsa.EncryptOAEP(sha256.New(), rand.Reader, publicKey, plain, nil)
		if err != nil {
			return nil, errUpstreamSignIn
		}
		encrypted = base64.StdEncoding.EncodeToString(blob)
	} else {
		secret := make([]byte, 32)
		rand.Read(secret)
		wrapped, err := rsa.EncryptOAEP(sha256.New(), rand.Reader, publicKey, secret, []byte("password-v2"))
		if err != nil {
			return nil, errUpstreamSignIn
		}
		c, err := aes.NewCipher(secret)
		if err != nil {
			return nil, errUpstreamSignIn
		}
		aead, err := cipher.NewGCM(c)
		if err != nil {
			return nil, errUpstreamSignIn
		}
		nonce := make([]byte, aead.NonceSize())
		rand.Read(nonce)
		sealed := aead.Seal(nil, nonce, plain, []byte("password-v2:"+key.Data.ID))
		encode := base64.StdEncoding.EncodeToString
		encrypted = strings.Join([]string{"v2", encode(wrapped), encode(nonce), encode(sealed)}, ".")
	}
	return map[string]string{"username": login.Username, "password_encrypted": encrypted, "encryption_key_id": key.Data.ID}, nil
}

type newAPIAccountKey struct {
	upstreamKeyGroup
	ID     int    `json:"id"`
	UserID int    `json:"user_id"`
	Name   string `json:"name"`
	Key    string `json:"key"`
}

func matchesNewAPIKey(channelKey, listedKey string) bool {
	raw, listed := strings.TrimPrefix(channelKey, "sk-"), strings.TrimPrefix(listedKey, "sk-")
	if raw == "" || listed == "" {
		return false
	}
	if !strings.Contains(listed, "*") {
		return raw == listed
	}
	// Official masked responses expose four leading and four trailing bytes.
	return len(raw) > 8 && listed == model.MaskTokenKey(raw)
}

// The stats endpoint only filters by name. Verify the channel's key against
// the authenticated user's key list and require an unambiguous name there,
// otherwise an identically named key can silently charge the wrong account.
func matchNewAPIAccountKeys(listed []newAPIAccountKey, userID int, wanted map[string]string) ([]newAPIAccountKey, error) {
	var matched []newAPIAccountKey
	seen := make(map[string]bool, len(wanted))
	for _, item := range listed {
		if key, ok := wanted[item.Name]; ok {
			if (item.UserID != 0 && item.UserID != userID) || !matchesNewAPIKey(key, item.Key) || seen[item.Name] {
				return nil, errUpstreamAccountRead
			}
			matched = append(matched, item)
			seen[item.Name] = true
		}
	}
	if len(matched) != len(wanted) {
		return nil, errUpstreamAccountRead
	}
	return matched, nil
}

func listNewAPIAccountKeys(get func(string, any) error) ([]newAPIAccountKey, error) {
	var listed []newAPIAccountKey
	seenIDs := map[int]bool{}
	// Old array responses start at page zero; modern page info normalizes
	// zero to one. Scan all pages to catch a duplicate name on a later page.
	page := 0
	for range 100 {
		path := fmt.Sprintf("/api/token/?p=%d&page_size=100&size=100", page)
		var envelope struct {
			Success bool            `json:"success"`
			Data    json.RawMessage `json:"data"`
		}
		if err := get(path, &envelope); err != nil || !envelope.Success {
			return nil, errUpstreamAccountRead
		}
		var items []newAPIAccountKey
		done := false
		switch common.GetJsonType(envelope.Data) {
		case "array":
			if common.Unmarshal(envelope.Data, &items) != nil {
				return nil, errUpstreamAccountRead
			}
			done = len(items) == 0
			page++
		case "object":
			var info struct {
				Page  int                `json:"page"`
				Total *int               `json:"total"`
				Items []newAPIAccountKey `json:"items"`
			}
			if common.Unmarshal(envelope.Data, &info) != nil || info.Items == nil || info.Total == nil || *info.Total < 0 {
				return nil, errUpstreamAccountRead
			}
			items = info.Items
			page = max(info.Page, page, 1) + 1
			done = len(seenIDs)+len(items) >= *info.Total
		default:
			return nil, errUpstreamAccountRead
		}
		if len(items) > 100 {
			return nil, errUpstreamAccountRead
		}
		for _, item := range items {
			if item.ID <= 0 || seenIDs[item.ID] || len(item.Name) > 1024 || len(item.Key) > 4096 {
				return nil, errUpstreamAccountRead
			}
			seenIDs[item.ID] = true
		}
		listed = append(listed, items...)
		if done {
			return listed, nil
		}
		if len(items) == 0 {
			break
		}
	}
	return nil, errUpstreamAccountRead
}

// Resolve exact channel keys owned by the logged-in account. Never substitute
// account-wide usage or send the actual relay key in an upstream URL.
func (s *upstreamBillingSession) sub2APIAccountKeys(ctx context.Context, keys []string) ([]newAPIAccountKey, error) {
	matched := make([]newAPIAccountKey, 0, len(keys))
	seen := make(map[int]bool, len(keys))
	for page := 1; page <= 100; page++ {
		var result struct {
			Code *int `json:"code"`
			Data struct {
				Items []newAPIAccountKey `json:"items"`
				Pages int                `json:"pages"`
			} `json:"data"`
		}
		if err := s.read(ctx, fmt.Sprintf("/api/v1/keys?page=%d&page_size=100", page), &result); err != nil {
			return nil, err
		}
		if result.Code == nil || *result.Code != 0 {
			return nil, errUpstreamAccountRead
		}
		for _, item := range result.Data.Items {
			if item.ID > 0 && slices.Contains(keys, item.Key) && !seen[item.ID] {
				seen[item.ID] = true
				matched = append(matched, item)
			}
		}
		if len(matched) == len(keys) {
			return matched, nil
		}
		if page >= result.Data.Pages || len(result.Data.Items) == 0 {
			break
		}
	}
	return nil, errUpstreamAccountRead
}

func sub2APIAccountCost(ctx context.Context, channel *model.Channel, b model.ChannelUpstreamBilling, r UpstreamCostRanges) (UpstreamCost, error) {
	s, err := upstreamPasswordSession(ctx, channel, b)
	if err != nil {
		return UpstreamCost{}, err
	}
	keys := channelUpstreamKeys(channel)
	if len(keys) == 0 {
		return UpstreamCost{}, ErrUpstreamNoKey
	}
	matched, err := s.sub2APIAccountKeys(ctx, keys)
	if err != nil {
		return UpstreamCost{}, err
	}
	timezone := r.Timezone
	if timezone == "" {
		timezone = "UTC"
	}
	loc, err := time.LoadLocation(timezone)
	if err != nil {
		return UpstreamCost{}, errUpstreamAccountRead
	}
	var me struct {
		Code *int `json:"code"`
		Data struct {
			ID      int      `json:"id"`
			Balance *float64 `json:"balance"`
		} `json:"data"`
	}
	if err := s.read(ctx, "/api/v1/auth/me", &me); err != nil || me.Code == nil || *me.Code != 0 || me.Data.ID != s.userID || me.Data.Balance == nil {
		return UpstreamCost{}, errUpstreamAccountRead
	}
	cost := UpstreamCost{Balance: me.Data.Balance}
	for _, key := range matched {
		for _, window := range []struct {
			start, end int64
			amount     *float64
		}{
			{r.TodayStart, r.Now, &cost.Today}, {r.YesterdayStart, r.TodayStart - 1, &cost.Yesterday}, {r.WeekStart, r.Now, &cost.Week},
		} {
			usd, err := s.sub2APIActualCost(ctx, key.ID, loc, window.start, window.end)
			if err != nil {
				return UpstreamCost{}, err
			}
			*window.amount += usd
		}
	}
	if len(matched) == 1 && (matched[0].UserID == 0 || matched[0].UserID == s.userID) {
		rateCtx, cancel := context.WithTimeout(ctx, groupLookupTimeout)
		defer cancel()
		lookup := billingGroupLookup{get: func(path string, out any) error { return s.read(rateCtx, path, out) }}
		cost.GroupRate = lookup.sub2APIRate(matched[0].upstreamKeyGroup)
	}
	return cost, nil
}

func (s *upstreamBillingSession) sub2APIActualCost(ctx context.Context, id int, loc *time.Location, start, end int64) (float64, error) {
	q := url.Values{
		"api_key_id": {strconv.Itoa(id)},
		"timezone":   {loc.String()},
		"start_date": {time.Unix(start, 0).In(loc).Format(time.DateOnly)},
		"end_date":   {time.Unix(end, 0).In(loc).Format(time.DateOnly)},
	}
	var stats struct {
		Code *int `json:"code"`
		Data struct {
			Total *float64 `json:"total_actual_cost"`
		} `json:"data"`
	}
	if err := s.read(ctx, "/api/v1/usage/stats?"+q.Encode(), &stats); err != nil || stats.Code == nil || *stats.Code != 0 || stats.Data.Total == nil {
		return 0, errUpstreamAccountRead
	}
	return *stats.Data.Total, nil
}
