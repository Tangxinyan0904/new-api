package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math"
	"net"
	"net/netip"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/samber/hot"
	"golang.org/x/net/idna"
	"golang.org/x/sync/singleflight"
	"golang.org/x/text/collate"
	"golang.org/x/text/language"
)

var (
	errBillingKeyRateLimit = common.NewMessage("The upstream limited key verification requests. Wait a few minutes and try again.")
	errUncoveredBillingKey = common.NewMessage("Some channel keys are not covered by the linked billing accounts.")
	errAmbiguousBillingKey = common.NewMessage("Multiple linked billing accounts matched the same channel key.")
	errBillingPanelURL     = common.NewMessage("Enter a valid HTTPS billing panel URL without credentials, query parameters or a fragment.")
	billingPanelPath       = regexp.MustCompile("^[a-zA-Z0-9._~/\\-]*$")
	sharedBillingReports   = hot.NewHotCache[string, *sharedBillingReport](hot.LRU, 256).WithTTL(upstreamCostCacheTTL).Build()
	sharedBillingFlight    singleflight.Group
)

func NormalizeBillingPanelURL(raw string) (string, error) {
	value := strings.TrimSpace(raw)
	u, err := url.Parse(value)
	if err != nil || len(value) > 2048 || u.Scheme != "https" || u.Opaque != "" || u.User != nil || u.Hostname() == "" || strings.ContainsAny(value, "?#%\\") || strings.Contains(u.Path, "//") || !billingPanelPath.MatchString(u.Path) {
		return "", errBillingPanelURL
	}
	// Preserve an optional deployment prefix but reject ambiguous path segments.
	prefix := strings.TrimSuffix(u.Path, "/")
	if prefix != "" && path.Clean(prefix) != prefix {
		return "", errBillingPanelURL
	}
	host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
	if ip, err := netip.ParseAddr(host); err == nil {
		host = ip.String()
		if ip.Is6() {
			host = "[" + host + "]"
		}
	} else {
		host, err = idna.Lookup.ToASCII(host)
		if err != nil || host == "" || strings.Contains(host, ":") || strings.Contains(host, "..") || strings.HasPrefix(host, ".") {
			return "", errBillingPanelURL
		}
	}
	port := u.Port()
	if port != "" {
		n, err := strconv.Atoi(port)
		if err != nil || n < 1 || n > 65535 {
			return "", errBillingPanelURL
		}
		if n != 443 {
			host = net.JoinHostPort(strings.Trim(host, "[]"), strconv.Itoa(n))
		}
	} else if strings.HasSuffix(u.Host, ":") {
		return "", errBillingPanelURL
	}
	return "https://" + host + prefix, nil
}

func sharedBillingAAD(a model.UpstreamBillingAccount) string {
	return "billing-account-v1|" + a.Id + "|" + a.Kind + "|" + a.PanelURL
}

func SetSharedBillingPassword(a *model.UpstreamBillingAccount, username, password string) error {
	panel, err := NormalizeBillingPanelURL(a.PanelURL)
	if err != nil {
		return err
	}
	a.PanelURL = panel
	if a.Id == "" || a.Kind != model.UpstreamBillingNewAPI && a.Kind != model.UpstreamBillingSub2API {
		return ErrUpstreamPasswordCredentials
	}
	encrypted, err := sealBillingLogin(sharedBillingAAD(*a), username, password)
	if err == nil {
		a.Credential = encrypted
	}
	return err
}

func sharedBillingSession(ctx context.Context, a model.UpstreamBillingAccount) (*upstreamBillingSession, error) {
	panel, err := NormalizeBillingPanelURL(a.PanelURL)
	if err != nil || panel != a.PanelURL {
		return nil, errBillingPanelURL
	}
	if common.TLSInsecureSkipVerify {
		return nil, errUpstreamPasswordTLS
	}
	if a.Id == "" || a.Kind != model.UpstreamBillingNewAPI && a.Kind != model.UpstreamBillingSub2API {
		return nil, ErrUpstreamPasswordCredentials
	}
	client, err := GetHttpClientWithProxy("")
	if err != nil {
		return nil, errUpstreamSignIn
	}
	aad := sharedBillingAAD(a)
	return billingLoginSession(ctx, panel, a.Kind, aad, a.Credential, common.GenerateHMAC(aad+"|"+a.Credential), client)
}

// Only account-owned IDs from the panel are sent back to the panel. Never
// transmit a channel key (or a fragment of one) to discover whether it belongs.
func (s *upstreamBillingSession) sharedBillingTokens(ctx context.Context, wanted map[string][]int) (map[int]billingTokenShare, error) {
	byID := map[int]billingTokenShare{}
	if len(wanted) == 0 {
		return byID, nil
	}
	if !s.newAPI {
		seenKeys := map[string]bool{}
		for page := 1; page <= 100; page++ {
			var res struct {
				Code *int `json:"code"`
				Data struct {
					Items []newAPIAccountKey `json:"items"`
					Pages int                `json:"pages"`
				} `json:"data"`
			}
			if err := s.read(ctx, fmt.Sprintf("/api/v1/keys?page=%d&page_size=100", page), &res); err != nil || res.Code == nil || *res.Code != 0 {
				return nil, errUpstreamAccountRead
			}
			for _, item := range res.Data.Items {
				if members, ok := wanted[item.Key]; ok {
					if item.ID <= 0 || seenKeys[item.Key] || byID[item.ID].channels != nil || (item.UserID != 0 && item.UserID != s.userID) {
						return nil, errUpstreamAccountRead
					}
					byID[item.ID] = billingTokenShare{upstreamKeyGroup: item.upstreamKeyGroup, raw: item.Key, channels: members}
					seenKeys[item.Key] = true
				}
			}
			if len(seenKeys) == len(wanted) {
				return byID, nil
			}
			if page >= res.Data.Pages || len(res.Data.Items) == 0 {
				return byID, nil
			}
		}
		return nil, errUpstreamAccountRead
	}
	// Serialize verification on the same session so a save racing an automatic
	// refresh does not consume the upstream's reveal allowance twice.
	s.proofMu.Lock()
	defer s.proofMu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, errUpstreamAccountRead
	}
	listed, err := listNewAPIAccountKeys(func(path string, out any) error { return s.read(ctx, path, out) })
	if err != nil {
		return nil, err
	}
	// Official statistics use the name. Reject even case/accent variants that
	// upstream SQL collations might aggregate into the same name.
	cmp := collate.New(language.Und, collate.Loose)
	var buf collate.Buffer
	names := map[string]int{}
	for _, item := range listed {
		buf.Reset()
		names[string(cmp.KeyFromString(&buf, strings.TrimRight(item.Name, " ")))]++
	}
	// Full keys may be returned by older panels. Modern panels return masks;
	// reveal only candidate IDs and compare actual secrets solely in memory.
	wantedMasks := make(map[string]bool, len(wanted))
	localKeys := make(map[string]string, len(wanted))
	now := time.Now()
	if s.proofs == nil {
		s.proofs = map[int]billingKeyProof{}
	}
	// A removed token must be re-verified if its ID ever reappears. A changed
	// mask or an expired proof can never establish ownership of the new key.
	masks := make(map[int]string, len(listed))
	for _, item := range listed {
		masks[item.ID] = strings.TrimPrefix(item.Key, "sk-")
	}
	for id, proof := range s.proofs {
		mask, exists := masks[id]
		if !exists || !now.Before(proof.expires) || common.GenerateHMAC(mask) != proof.mask {
			delete(s.proofs, id)
		}
	}

	for key := range wanted {
		wantedMasks[model.MaskTokenKey(key)] = true
		localKeys[common.GenerateHMAC(key)] = key
	}
	var reveal []int
	candidates := map[int]newAPIAccountKey{}
	for _, item := range listed {
		k := strings.TrimPrefix(item.Key, "sk-")
		if strings.Contains(k, "*") {
			if !wantedMasks[k] {
				continue
			}
			if proof, ok := s.proofs[item.ID]; ok && localKeys[proof.digest] != "" {
				item.Key = localKeys[proof.digest]
			} else {
				reveal = append(reveal, item.ID)
			}
		} else if _, ok := wanted[k]; !ok {
			continue
		}
		if item.UserID != 0 && item.UserID != s.userID {
			return nil, errUpstreamAccountRead
		}
		candidates[item.ID] = item
	}
	for batch := range slices.Chunk(reveal, 100) {
		var res struct {
			Success bool `json:"success"`
			Data    struct {
				Keys map[string]string `json:"keys"`
			} `json:"data"`
		}
		if err := s.jsonRequest(ctx, "/api/token/batch/keys", map[string][]int{"ids": batch}, &res); err != nil {
			return nil, err
		}
		if !res.Success {
			return nil, errUpstreamAccountRead
		}
		for _, id := range batch {
			item := candidates[id]
			raw := strings.TrimPrefix(res.Data.Keys[strconv.Itoa(id)], "sk-")
			if raw == "" || strings.Contains(raw, "*") || model.MaskTokenKey(raw) != strings.TrimPrefix(item.Key, "sk-") {
				return nil, errUpstreamAccountRead
			}
			if _, ok := wanted[raw]; ok {
				s.proofs[id] = billingKeyProof{mask: common.GenerateHMAC(masks[id]), digest: common.GenerateHMAC(raw), expires: time.Now().Add(5 * time.Minute)}
			}
			item.Key = raw
			candidates[id] = item
		}
	}
	found := map[string]bool{}
	for id, item := range candidates {
		raw := strings.TrimPrefix(item.Key, "sk-")
		members, ok := wanted[raw]
		if !ok {
			continue
		}
		buf.Reset()
		if found[raw] || strings.TrimSpace(item.Name) == "" || names[string(cmp.KeyFromString(&buf, strings.TrimRight(item.Name, " ")))] != 1 {
			return nil, errUpstreamAccountRead
		}
		found[raw] = true
		byID[id] = billingTokenShare{upstreamKeyGroup: item.upstreamKeyGroup, raw: raw, name: item.Name, channels: members}
	}
	return byID, nil
}

type billingKeyProof struct {
	mask, digest string
	expires      time.Time
}

type billingTokenShare struct {
	upstreamKeyGroup
	raw      string
	name     string
	channels []int
}

func (s *upstreamBillingSession) sharedBillingBalance(ctx context.Context) (balance, unit float64, userGroup json.RawMessage, err error) {
	if !s.newAPI {
		var me struct {
			Code *int `json:"code"`
			Data struct {
				ID      int      `json:"id"`
				Balance *float64 `json:"balance"`
			} `json:"data"`
		}
		if err := s.read(ctx, "/api/v1/auth/me", &me); err != nil || me.Code == nil || *me.Code != 0 || me.Data.ID != s.userID || me.Data.Balance == nil {
			return 0, 0, nil, errUpstreamAccountRead
		}
		return *me.Data.Balance, 1, nil, nil
	}
	var me struct {
		Success bool `json:"success"`
		Data    struct {
			ID    int             `json:"id"`
			Quota *float64        `json:"quota"`
			Group json.RawMessage `json:"group"`
		} `json:"data"`
	}
	if err = s.read(ctx, "/api/user/self", &me); err != nil || !me.Success || me.Data.ID != s.userID || me.Data.Quota == nil {
		return 0, 0, nil, errUpstreamAccountRead
	}
	var status struct {
		Success bool `json:"success"`
		Data    struct {
			Unit *float64 `json:"quota_per_unit"`
		} `json:"data"`
	}
	if err = s.read(ctx, "/api/status", &status); err != nil || !status.Success {
		return 0, 0, nil, errUpstreamAccountRead
	}
	unit = newAPIDefaultQuotaPerUnit
	if status.Data.Unit != nil {
		unit = *status.Data.Unit
	}
	if unit <= 0 || math.IsInf(*me.Data.Quota/unit, 0) {
		return 0, 0, nil, errUpstreamAccountRead
	}
	return *me.Data.Quota / unit, unit, me.Data.Group, nil
}

func CheckSharedBillingAccount(ctx context.Context, a *model.UpstreamBillingAccount, channels []*model.Channel) error {
	r := UpstreamCostRanges{Now: time.Now().Unix(), Timezone: "UTC"}
	r.TodayStart = r.Now
	_, uid, err := readSharedBilling(ctx, *a, channels, r, true)
	if err == nil {
		a.UpstreamUserId = uid
	}
	return err
}

type sharedBillingReport struct {
	matched  map[int][]string // HMACs of the original channel keys, never returned to the API
	failure  error
	results  map[int]UpstreamCostResult
	forecast UpstreamAccountForecast
}

func readSharedBilling(ctx context.Context, a model.UpstreamBillingAccount, channels []*model.Channel, r UpstreamCostRanges, checking bool) (*sharedBillingReport, int, error) {
	s, err := sharedBillingSession(ctx, a)
	if err != nil {
		return nil, 0, err
	}
	if !checking && s.userID != a.UpstreamUserId {
		return nil, 0, errUpstreamAccountRead
	}
	balance, unit, userGroup, err := s.sharedBillingBalance(ctx)
	if err != nil {
		return nil, 0, err
	}
	loc, err := time.LoadLocation(r.Timezone)
	if err != nil {
		return nil, 0, errUpstreamAccountRead
	}
	owners := map[string][]int{}
	out := &sharedBillingReport{
		matched:  map[int][]string{},
		results:  map[int]UpstreamCostResult{},
		forecast: UpstreamAccountForecast{AccountId: a.Id, AccountName: a.Name, Kind: a.Kind, BaseURL: a.PanelURL, Balance: balance},
	}
	now := time.Now().Unix()
	for _, ch := range channels {
		if ch == nil {
			return nil, 0, errUpstreamAccountRead
		}
		keys := channelUpstreamKeys(ch)
		if checking && len(keys) == 0 {
			return nil, 0, ErrUpstreamNoKey
		}
		for _, k := range keys {
			if s.newAPI {
				k = strings.TrimPrefix(k, "sk-")
			}
			if k == "" {
				return nil, 0, ErrUpstreamNoKey
			}
			if !slices.Contains(owners[k], ch.Id) {
				owners[k] = append(owners[k], ch.Id)
			}
		}
		out.results[ch.Id] = UpstreamCostResult{FetchedAt: now, Cost: UpstreamCost{Balance: &balance}}

	}
	tokens, err := s.sharedBillingTokens(ctx, owners)
	if err != nil {
		return nil, 0, err
	}
	owned := make(map[string]bool, len(tokens))
	for _, token := range tokens {
		owned[token.raw] = true
	}
	for _, ch := range channels {
		for _, key := range channelUpstreamKeys(ch) {
			raw := key
			if s.newAPI {
				raw = strings.TrimPrefix(raw, "sk-")
			}
			if owned[raw] {
				out.matched[ch.Id] = append(out.matched[ch.Id], common.GenerateHMAC(key))
			}
		}
		if len(out.matched[ch.Id]) == 0 {
			if checking {
				return nil, 0, errUncoveredBillingKey
			}
			out.results[ch.Id] = UpstreamCostResult{Err: errUncoveredBillingKey, FetchedAt: now}
		} else {
			out.forecast.ChannelIds = append(out.forecast.ChannelIds, ch.Id)
		}
	}
	var spent float64
	get := func(path string, out any) error { return s.read(ctx, path, out) }
	for _, id := range slices.Sorted(maps.Keys(tokens)) {
		key := tokens[id]
		for i, w := range [][2]int64{{r.TodayStart, r.Now}, {r.YesterdayStart, r.TodayStart - 1}, {r.WeekStart, r.Now}} {
			var amount float64
			if s.newAPI {
				amount, err = newAPIUsedQuota(get, key.name, w[0], w[1])
				amount /= unit
			} else {
				amount, err = s.sub2APIActualCost(ctx, id, loc, w[0], w[1])
			}
			if err != nil || math.IsInf(amount, 0) {
				return nil, 0, errUpstreamAccountRead
			}
			if checking {
				break
			}
			if i < 2 {
				spent += amount
			}
			// Only the key's total is observable. Attribute an equal share to each
			// linked channel using that key; never multiply the account total.
			part := amount / float64(len(key.channels))
			for _, channelID := range key.channels {
				result := out.results[channelID]
				switch i {
				case 0:
					result.Cost.Today += part
				case 1:
					result.Cost.Yesterday += part
				case 2:
					result.Cost.Week += part
				}
				out.results[channelID] = result
			}
		}
	}
	// Enrich a completed bill with the owning panel's group metadata.
	// Only a single matched key gives a channel an unambiguous baseline.
	if !checking {
		rateCtx, cancel := context.WithTimeout(ctx, groupLookupTimeout)
		defer cancel()
		lookup := billingGroupLookup{get: func(path string, out any) error { return s.read(rateCtx, path, out) }, userGroup: userGroup}
		for _, key := range tokens {
			for _, chID := range key.channels {
				if len(out.matched[chID]) != 1 {
					continue
				}
				result := out.results[chID]
				if s.newAPI {
					result.Cost.GroupRate = lookup.newAPIRate(key.upstreamKeyGroup)
				} else {
					result.Cost.GroupRate = lookup.sub2APIRate(key.upstreamKeyGroup)
				}
				out.results[chID] = result
			}
		}
	}
	out.forecast.setSpendForecast(spent, r)
	slices.Sort(out.forecast.ChannelIds)
	return out, s.userID, nil
}

// querySharedAccount resolves only the keys this account owns. Other keys on a
// channel can be owned by another linked account. Validate full coverage after
// all those independent reports are available.
func querySharedAccount(ctx context.Context, a model.UpstreamBillingAccount, byID map[int]*model.Channel, r UpstreamCostRanges, refresh bool) *sharedBillingReport {
	ids := slices.Clone(a.ChannelIds)
	slices.Sort(ids)
	members := make([]*model.Channel, 0, len(ids))
	signature := []string{sharedBillingAAD(a), a.Name, a.Credential, strconv.Itoa(a.UpstreamUserId), strconv.FormatBool(common.TLSInsecureSkipVerify), fmt.Sprint(r.TodayStart, r.YesterdayStart, r.WeekStart), r.Timezone}
	for _, id := range ids {
		ch := byID[id]
		members = append(members, ch)
		signature = append(signature, strconv.Itoa(id))
		if ch != nil {
			signature = append(signature, common.GenerateHMAC(ch.Key))
		}
	}
	encoded, _ := common.Marshal(signature)
	cacheKey := common.GenerateHMAC(string(encoded))
	report, found, _ := sharedBillingReports.Get(cacheKey)
	if !found || refresh {
		v, _, _ := sharedBillingFlight.Do(cacheKey, func() (any, error) {
			if !refresh {
				if cached, ok, _ := sharedBillingReports.Get(cacheKey); ok {
					return cached, nil
				}
			}
			data, _, err := readSharedBilling(ctx, a, members, r, false)
			ttl := upstreamCostCacheTTL
			if err != nil {
				data = &sharedBillingReport{failure: err}
				ttl = upstreamCostErrorCacheTTL
			}
			if ctx.Err() == nil {
				sharedBillingReports.SetWithTTL(cacheKey, data, ttl)
			}
			return data, nil
		})
		report = v.(*sharedBillingReport)
	}
	return report
}

func QuerySharedBillingCosts(ctx context.Context, accounts []model.UpstreamBillingAccount, channels []*model.Channel, r UpstreamCostRanges, refresh bool) (map[int]UpstreamCostResult, []UpstreamAccountForecast) {
	byID := make(map[int]*model.Channel, len(channels))
	for _, ch := range channels {
		byID[ch.Id] = ch
	}
	var wg sync.WaitGroup
	slots := make(chan struct{}, upstreamCostConcurrency)
	reports := make([]*sharedBillingReport, len(accounts))
	for i, a := range accounts {
		if len(a.ChannelIds) == 0 {
			continue
		}
		wg.Go(func() {
			slots <- struct{}{}
			defer func() { <-slots }()
			reports[i] = querySharedAccount(ctx, a, byID, r, refresh)
		})
	}
	wg.Wait()
	results := map[int]UpstreamCostResult{}
	forecasts := []UpstreamAccountForecast{}
	matches := map[int]map[string]bool{}
	for i, a := range accounts {
		report := reports[i]
		if report == nil {
			continue
		}
		for _, id := range a.ChannelIds {
			total := results[id]
			ch := report.results[id]
			total.Shares = append(total.Shares, AccountCostShare{
				AccountID: a.Id, Cost: ch.Cost, Rate: a.UsdRate, Err: errors.Join(report.failure, ch.Err),
			})
			if report.failure != nil {
				total.Err = report.failure
				total.FetchedAt = time.Now().Unix()
				results[id] = total
				continue
			}
			if total.FetchedAt == 0 || ch.FetchedAt < total.FetchedAt {
				total.FetchedAt = ch.FetchedAt
			}
			if ch.Err != nil {
				total.Err = ch.Err
			}
			if matches[id] == nil {
				matches[id] = map[string]bool{}
			}
			for _, fp := range report.matched[id] {
				if matches[id][fp] {
					total.Err = errAmbiguousBillingKey
				}
				matches[id][fp] = true
			}
			total.Cost.Today += ch.Cost.Today
			total.Cost.Yesterday += ch.Cost.Yesterday
			total.Cost.Week += ch.Cost.Week
			total.SharedSiteCost.Today += ch.Cost.Today * a.UsdRate
			total.SharedSiteCost.Yesterday += ch.Cost.Yesterday * a.UsdRate
			total.SharedSiteCost.Week += ch.Cost.Week * a.UsdRate
			results[id] = total
		}
		if report.failure == nil && len(report.forecast.ChannelIds) > 0 {
			forecasts = append(forecasts, report.forecast)
		}
	}
	for id, total := range results {
		ch := byID[id]
		if total.Err == nil && ch != nil {
			for _, key := range channelUpstreamKeys(ch) {
				if !matches[id][common.GenerateHMAC(key)] {
					total.Err = errUncoveredBillingKey
					break
				}
			}
		}
		if total.Err != nil {
			total.Cost = UpstreamCost{}
			total.SharedSiteCost = UpstreamCost{}
		}
		results[id] = total
	}
	slices.SortFunc(forecasts, func(a, b UpstreamAccountForecast) int { return slices.Compare(a.ChannelIds, b.ChannelIds) })
	return results, forecasts
}
