package service

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
)

const (
	upstreamCostRequestTimeout = 20 * time.Second
	// Three sequential usage windows must fit in the collector's four minutes.
	// Each window shares its deadline across the initial read and refreshes.
	sub2apiUsageTimeout       = time.Minute
	upstreamCostMaxBodyBytes  = 4 << 20
	upstreamCostCacheTTL      = 5 * time.Minute
	upstreamCostErrorCacheTTL = time.Minute
	// upstreamCostConcurrency bounds how many channels are queried at once.
	upstreamCostConcurrency = 6
	// newAPIDefaultQuotaPerUnit is new-api's quota per dollar unless the
	// upstream reports another one.
	newAPIDefaultQuotaPerUnit = 500000
	// newAPILookupCacheTTL keeps token names and quota units, which rarely
	// change. new-api allows only 20 token lookups per 20 minutes per IP.
	newAPILookupCacheTTL = 6 * time.Hour
)

var (
	ErrUpstreamNoKey          = common.NewMessage("The channel has no key")
	ErrUpstreamNoBaseURL      = common.NewMessage("The channel has no address")
	ErrUpstreamNoDailyUsage   = common.NewMessage("This sub2api does not report daily usage. Update it to a newer version.")
	errUpstreamUsagePending   = common.NewMessage("Daily usage is not ready yet. Please try again later.")
	ErrUpstreamBaseURLChanged = common.NewMessage("The channel address changed. Enter the access token again.")
	ErrUpstreamTokenUnknown   = common.NewMessage("The upstream did not return the key's name")
)

// UpstreamCostRanges are the ranges of the cost statistics page, in the
// viewer's time zone. The week starts six days before today.
type UpstreamCostRanges struct {
	TodayStart     int64
	YesterdayStart int64
	WeekStart      int64
	Now            int64
	// Timezone is the viewer's IANA time zone; sub2api splits days with it.
	Timezone string
}

// UpstreamCost is what an upstream charged, in the upstream's dollars.
type UpstreamCost struct {
	GroupRate *UpstreamGroupRate `json:"-"`
	Today     float64            `json:"today"`
	Yesterday float64            `json:"yesterday"`
	Week      float64            `json:"week"`
	// Balance is what is left on the upstream account, nil when the upstream
	// does not say.
	Balance *float64 `json:"balance"`
}

// AccountCostShare records the portion assigned to one linked account after
// upstream key deduplication, before conversion to this site's currency.
type AccountCostShare struct {
	AccountID string
	Cost      UpstreamCost
	Rate      float64
	Err       error
}

// UpstreamCostResult is a channel's upstream cost or why it could not be read.
type UpstreamCostResult struct {
	// For linked accounts, expenses converted with each account's USD rate.
	Shares         []AccountCostShare
	SharedSiteCost UpstreamCost
	Cost           UpstreamCost
	Err            error
	FetchedAt      int64
}

type upstreamCostCacheEntry struct {
	result  UpstreamCostResult
	expires time.Time
}

var (
	upstreamCostCacheMu sync.Mutex
	upstreamCostCache   = map[string]upstreamCostCacheEntry{}

	newAPILookupCacheMu sync.Mutex
	newAPILookupCache   = map[string]newAPILookupCacheEntry{}
)

type newAPILookupCacheEntry struct {
	value   string
	expires time.Time
}

// cachedNewAPILookup returns lookup's answer for key, asking again only after
// newAPILookupCacheTTL. Failures are not kept.
func cachedNewAPILookup(key string, lookup func() (string, error)) (string, error) {
	newAPILookupCacheMu.Lock()
	entry, cached := newAPILookupCache[key]
	newAPILookupCacheMu.Unlock()
	if cached && time.Now().Before(entry.expires) {
		return entry.value, nil
	}
	value, err := lookup()
	if err != nil {
		return "", err
	}
	newAPILookupCacheMu.Lock()
	newAPILookupCache[key] = newAPILookupCacheEntry{value: value, expires: time.Now().Add(newAPILookupCacheTTL)}
	newAPILookupCacheMu.Unlock()
	return value, nil
}

// upstreamGet sends a GET to the channel's address through the channel's
// proxy and decodes the JSON answer into out.
func upstreamGet(ctx context.Context, channel *model.Channel, path string, headers map[string]string, out any) error {
	ctx, cancel := context.WithTimeout(ctx, upstreamCostRequestTimeout)
	defer cancel()
	return readUpstreamJSON(ctx, channel, path, headers, out)
}

// readUpstreamJSON uses the deadline of the billing operation that owns the request.
func readUpstreamJSON(ctx context.Context, channel *model.Channel, path string, headers map[string]string, out any) error {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(channel.GetBaseURL(), "/")+path, nil)
	if err != nil {
		return common.NewMessage("Upstream unreachable: {{error}}", map[string]any{"error": err.Error()})
	}
	for name, value := range headers {
		request.Header.Set(name, value)
	}
	setting := channel.GetSetting()
	client, err := GetHttpClientWithProxySettings(setting.Proxy, setting)
	if err != nil {
		return common.NewMessage("Upstream unreachable: {{error}}", map[string]any{"error": err.Error()})
	}
	// Keep channel keys and tokens on the configured upstream origin.
	copyClient := *client
	copyClient.CheckRedirect = stopBillingRedirect
	response, err := copyClient.Do(request)
	if err != nil {
		return common.NewMessage("Upstream unreachable: {{error}}", map[string]any{"error": err.Error()})
	}
	defer response.Body.Close()
	body, err := io.ReadAll(io.LimitReader(response.Body, upstreamCostMaxBodyBytes))
	if err != nil {
		return common.NewMessage("Upstream unreachable: {{error}}", map[string]any{"error": err.Error()})
	}
	if response.StatusCode != http.StatusOK {
		var failure struct {
			Message string `json:"message"`
			Error   struct {
				Message string `json:"message"`
			} `json:"error"`
		}
		_ = common.Unmarshal(body, &failure)
		message := cmp.Or(failure.Error.Message, failure.Message, http.StatusText(response.StatusCode))
		return common.NewMessage("Upstream answered {{status}}: {{error}}", map[string]any{"status": response.StatusCode, "error": truncateUpstreamMessage(message)})
	}
	if err := common.Unmarshal(body, out); err != nil {
		return common.NewMessage("The upstream answer could not be read. Check the upstream type.")
	}
	return nil
}

func truncateUpstreamMessage(message string) string {
	runes := []rune(message)
	if len(runes) > 200 {
		return string(runes[:200]) + "…"
	}
	return message
}

// channelUpstreamKeys returns the channel's distinct keys.
func channelUpstreamKeys(channel *model.Channel) []string {
	keys := make([]string, 0)
	for _, key := range channel.GetKeys() {
		key = strings.TrimSpace(key)
		if key != "" && !slices.Contains(keys, key) {
			keys = append(keys, key)
		}
	}
	return keys
}

// sub2apiWindowCost returns what a sub2api key was charged from the start of
// the day days-1 days ago, in timezone, until now, and what the key can still
// spend: the wallet balance, the subscription's remainder or the key's own
// limit, whichever applies to it.
func sub2apiWindowCost(ctx context.Context, channel *model.Channel, key string, days int, timezone string) (float64, *float64, error) {
	ctx, cancel := context.WithTimeoutCause(ctx, sub2apiUsageTimeout, errUpstreamUsagePending)
	defer cancel()
	path := "/v1/usage?days=" + strconv.Itoa(days) + "&timezone=" + url.QueryEscape(timezone)
	headers := map[string]string{"Authorization": "Bearer " + key}
	for attempt := 0; ; attempt++ {
		var response struct {
			Remaining  *float64 `json:"remaining"`
			DailyUsage *[]struct {
				ActualCost float64 `json:"actual_cost"`
			} `json:"daily_usage"`
			Statistics json.RawMessage `json:"statistics"`
		}
		if err := readUpstreamJSON(ctx, channel, path, headers, &response); err != nil {
			if attempt > 0 && ctx.Err() != nil {
				return 0, nil, context.Cause(ctx)
			}
			return 0, nil, err
		}
		// Other sub2api variants can use a different shape for this extension.
		// Decode it separately so it cannot invalidate an ordinary daily bill.
		var statistics struct {
			DailyUsage *struct {
				State      string `json:"state"`
				Refreshing bool   `json:"refreshing"`
			} `json:"daily_usage"`
		}
		if len(response.Statistics) != 0 {
			_ = common.Unmarshal(response.Statistics, &statistics)
		}
		// Duomi refreshes stale rows in the background. Only pending data is
		// provisional. An ordinary empty array is a real zero-spend day.
		report := statistics.DailyUsage
		pending := report != nil && report.State == "pending"
		if response.DailyUsage != nil && !pending {
			total := 0.0
			for _, day := range *response.DailyUsage {
				total += day.ActualCost
			}
			return total, response.Remaining, nil
		}
		if report == nil && attempt == 0 {
			return 0, nil, ErrUpstreamNoDailyUsage
		}
		// Poll only the affected window, after 1, 2, 4, 8 and 16 seconds.
		if attempt >= 5 || report == nil || (!pending && !report.Refreshing) {
			return 0, nil, errUpstreamUsagePending
		}
		select {
		case <-ctx.Done():
			return 0, nil, context.Cause(ctx)
		case <-time.After(time.Second << attempt):
		}
	}
}

// sub2apiCost reads the spend of the channel's keys. sub2api may group its
// daily rows by its own time zone, so each range is taken from windows that
// start at the viewer's midnight: yesterday is the two-day window minus today.
func sub2apiCost(ctx context.Context, channel *model.Channel, ranges UpstreamCostRanges) (UpstreamCost, error) {
	keys := channelUpstreamKeys(channel)
	if len(keys) == 0 {
		return UpstreamCost{}, ErrUpstreamNoKey
	}
	cost := UpstreamCost{}
	for _, key := range keys {
		today, remaining, err := sub2apiWindowCost(ctx, channel, key, 1, ranges.Timezone)
		if err != nil {
			return UpstreamCost{}, err
		}
		twoDays, _, err := sub2apiWindowCost(ctx, channel, key, 2, ranges.Timezone)
		if err != nil {
			return UpstreamCost{}, err
		}
		week, _, err := sub2apiWindowCost(ctx, channel, key, 7, ranges.Timezone)
		if err != nil {
			return UpstreamCost{}, err
		}
		cost.Today += today
		cost.Yesterday += max(twoDays-today, 0)
		cost.Week += week
		// Keys of one account share its balance; keep the first one reported.
		if cost.Balance == nil {
			cost.Balance = remaining
		}
	}
	if len(keys) == 1 {
		cost.GroupRate = sub2APIKeyGroupRate(ctx, channel, keys[0])
	}
	return cost, nil
}

// newAPITokenName looks up the name of a new-api key; account statistics are
// filtered by token name.
func newAPITokenName(ctx context.Context, channel *model.Channel, key string) (string, error) {
	return cachedNewAPILookup("name|"+common.GenerateHMAC(model.UpstreamAddress(channel.GetBaseURL())+"|"+key), func() (string, error) {
		var response struct {
			Data struct {
				Name string `json:"name"`
			} `json:"data"`
		}
		if err := upstreamGet(ctx, channel, "/api/usage/token/", map[string]string{"Authorization": "Bearer " + key}, &response); err != nil {
			return "", err
		}
		if response.Data.Name == "" {
			return "", ErrUpstreamTokenUnknown
		}
		return response.Data.Name, nil
	})
}

func newAPIQuotaPerUnit(ctx context.Context, channel *model.Channel) (float64, error) {
	value, err := cachedNewAPILookup("unit|"+channel.GetBaseURL(), func() (string, error) {
		var response struct {
			Data struct {
				QuotaPerUnit float64 `json:"quota_per_unit"`
			} `json:"data"`
		}
		if err := upstreamGet(ctx, channel, "/api/status", nil, &response); err != nil {
			return "", err
		}
		if response.Data.QuotaPerUnit <= 0 {
			return strconv.Itoa(newAPIDefaultQuotaPerUnit), nil
		}
		return strconv.FormatFloat(response.Data.QuotaPerUnit, 'f', -1, 64), nil
	})
	if err != nil {
		return 0, err
	}
	return strconv.ParseFloat(value, 64)
}

// newAPIQuota reads the account balance or token-filtered usage with either a
// user access token or an authenticated upstream session.
func newAPIQuota(get func(string, any) error, path string) (float64, error) {
	var response struct {
		Success bool `json:"success"`
		Data    struct {
			Quota *float64 `json:"quota"`
		} `json:"data"`
	}
	if err := get(path, &response); err != nil {
		return 0, err
	}
	if !response.Success || response.Data.Quota == nil {
		return 0, errUpstreamAccountRead
	}
	return *response.Data.Quota, nil
}

func newAPIUsedQuota(get func(string, any) error, tokenName string, start, end int64) (float64, error) {
	path := fmt.Sprintf("/api/log/self/stat?type=%d&start_timestamp=%d&end_timestamp=%d&token_name=%s",
		model.LogTypeConsume, start, end, url.QueryEscape(tokenName))
	return newAPIQuota(get, path)
}

type newAPIBillingAccess struct {
	read       func(context.Context, string, any) error
	tokenNames []string
	userID     int
	keyGroup   upstreamKeyGroup
}

func (a newAPIBillingAccess) reader(ctx context.Context) func(string, any) error {
	return func(path string, out any) error { return a.read(ctx, path, out) }
}

func openNewAPIBillingAccess(ctx context.Context, channel *model.Channel, billing model.ChannelUpstreamBilling, keys []string) (newAPIBillingAccess, error) {
	var access newAPIBillingAccess
	if model.UpstreamAddress(billing.BaseURL) != model.UpstreamAddress(channel.GetBaseURL()) {
		return access, ErrUpstreamBaseURLChanged
	}
	if len(keys) == 0 {
		return access, ErrUpstreamNoKey
	}
	if billing.PasswordLogin() {
		account, err := upstreamPasswordSession(ctx, channel, billing)
		if err != nil {
			return access, err
		}
		access.userID, access.read = account.userID, account.read
	} else {
		headers := map[string]string{"Authorization": "Bearer " + billing.AccessToken, "New-Api-User": strconv.Itoa(billing.UpstreamUserId)}
		access.userID = billing.UpstreamUserId
		access.read = func(ctx context.Context, path string, out any) error {
			return upstreamGet(ctx, channel, path, headers, out)
		}
	}
	wanted := make(map[string]string, len(keys))
	for _, key := range keys {
		name, err := newAPITokenName(ctx, channel, key)
		if billing.PasswordLogin() && (err != nil || name == "" || wanted[name] != "") {
			return access, errUpstreamAccountRead
		}
		if err != nil {
			return access, err
		}
		if _, ok := wanted[name]; !ok {
			access.tokenNames = append(access.tokenNames, name)
		}
		wanted[name] = key
	}
	if billing.PasswordLogin() {
		listed, err := listNewAPIAccountKeys(access.reader(ctx))
		if err != nil {
			return access, err
		}
		matched, err := matchNewAPIAccountKeys(listed, access.userID, wanted)
		if err != nil {
			return access, err
		}
		if len(matched) == 1 {
			access.keyGroup = matched[0].upstreamKeyGroup
		}
	}
	return access, nil
}

// newAPICost reads the spend of the channel's keys from the new-api account
// the access token belongs to.
func newAPICost(ctx context.Context, channel *model.Channel, billing model.ChannelUpstreamBilling, ranges UpstreamCostRanges, directory *newAPIGroupDirectory) (UpstreamCost, error) {
	keys := channelUpstreamKeys(channel)
	account, err := openNewAPIBillingAccess(ctx, channel, billing, keys)
	if err != nil {
		return UpstreamCost{}, err
	}
	quotaPerUnit, err := newAPIQuotaPerUnit(ctx, channel)
	if err != nil {
		if billing.PasswordLogin() {
			return UpstreamCost{}, errUpstreamAccountRead
		}
		return UpstreamCost{}, err
	}
	cost := UpstreamCost{}
	get := account.reader(ctx)
	for _, name := range account.tokenNames {
		today, err := newAPIUsedQuota(get, name, ranges.TodayStart, ranges.Now)
		if err != nil {
			return UpstreamCost{}, err
		}
		yesterday, err := newAPIUsedQuota(get, name, ranges.YesterdayStart, ranges.TodayStart-1)
		if err != nil {
			return UpstreamCost{}, err
		}
		week, err := newAPIUsedQuota(get, name, ranges.WeekStart, ranges.Now)
		if err != nil {
			return UpstreamCost{}, err
		}
		cost.Today += today / quotaPerUnit
		cost.Yesterday += yesterday / quotaPerUnit
		cost.Week += week / quotaPerUnit
	}
	var profile struct {
		Success bool `json:"success"`
		Data    struct {
			Quota *float64        `json:"quota"`
			ID    json.RawMessage `json:"id"`
			Group json.RawMessage `json:"group"`
		} `json:"data"`
	}
	if err := get("/api/user/self", &profile); err != nil {
		return UpstreamCost{}, err
	}
	if !profile.Success || profile.Data.Quota == nil {
		return UpstreamCost{}, errUpstreamAccountRead
	}
	cost.Balance = new(*profile.Data.Quota / quotaPerUnit)
	var userID int
	if len(profile.Data.ID) > 0 && (common.Unmarshal(profile.Data.ID, &userID) != nil || userID != account.userID) {
		return cost, nil
	}
	if len(keys) == 1 && canReadChannelGroup(channel) {
		rateCtx, cancel := context.WithTimeout(ctx, groupLookupTimeout)
		defer cancel()
		lookup := billingGroupLookup{get: account.reader(rateCtx), userGroup: profile.Data.Group}
		if billing.PasswordLogin() {
			cost.GroupRate = lookup.newAPIRate(account.keyGroup)
		} else {
			// Listing keys is optional for an access token. Only match the
			// directory after the account bill has succeeded.
			cost.GroupRate = directory.rate(lookup, account.userID, account.tokenNames[0], keys[0])
		}
	}
	return cost, nil
}

// QueryChannelUpstreamCost reads what the channel's upstream charged in the
// ranges.
func QueryChannelUpstreamCost(ctx context.Context, channel *model.Channel, billing model.ChannelUpstreamBilling, ranges UpstreamCostRanges) (UpstreamCost, error) {
	return queryChannelUpstreamCost(ctx, channel, billing, ranges, &newAPIGroupDirectory{})
}

func queryChannelUpstreamCost(ctx context.Context, channel *model.Channel, billing model.ChannelUpstreamBilling, ranges UpstreamCostRanges, directory *newAPIGroupDirectory) (UpstreamCost, error) {
	if channel.GetBaseURL() == "" {
		return UpstreamCost{}, ErrUpstreamNoBaseURL
	}
	switch billing.Kind {
	case model.UpstreamBillingSub2API:
		return sub2apiCost(ctx, channel, ranges)
	case model.UpstreamBillingSub2APIPassword:
		return sub2APIAccountCost(ctx, channel, billing, ranges)
	case model.UpstreamBillingNewAPI, model.UpstreamBillingNewAPIPassword:
		return newAPICost(ctx, channel, billing, ranges, directory)
	}
	return UpstreamCost{}, errors.New("unknown upstream billing kind")
}

// CheckChannelUpstreamBilling makes a cheap request with billing so a wrong
// upstream type, key or access token is reported when it is saved.
func CheckChannelUpstreamBilling(ctx context.Context, channel *model.Channel, billing *model.ChannelUpstreamBilling) error {
	if channel.GetBaseURL() == "" {
		return ErrUpstreamNoBaseURL
	}
	keys := channelUpstreamKeys(channel)
	if len(keys) == 0 {
		return ErrUpstreamNoKey
	}
	switch billing.Kind {
	case model.UpstreamBillingSub2APIPassword:
		account, err := upstreamPasswordSession(ctx, channel, *billing)
		if err != nil {
			return err
		}
		billing.UpstreamUserId = account.userID
		matched, err := account.sub2APIAccountKeys(ctx, keys)
		if err != nil {
			return err
		}
		now := common.GetTimestamp()
		_, err = account.sub2APIActualCost(ctx, matched[0].ID, time.UTC, now, now)
		return err
	case model.UpstreamBillingSub2API:
		_, _, err := sub2apiWindowCost(ctx, channel, keys[0], 1, "UTC")
		return err
	case model.UpstreamBillingNewAPI:
		keys = keys[:1]
	}
	account, err := openNewAPIBillingAccess(ctx, channel, *billing, keys)
	if err != nil {
		return err
	}
	billing.UpstreamUserId = account.userID
	now := common.GetTimestamp()
	_, err = newAPIUsedQuota(account.reader(ctx), account.tokenNames[0], now-60, now)
	return err
}

// QueryChannelUpstreamCosts reads the upstream cost of each channel that has
// upstream billing, a few channels at a time. Results are cached for five
// minutes, failures for one, unless refresh is set.
func QueryChannelUpstreamCosts(ctx context.Context, channels []*model.Channel, billings map[int]model.ChannelUpstreamBilling, ranges UpstreamCostRanges, refresh bool) map[int]UpstreamCostResult {
	results := make(map[int]UpstreamCostResult, len(channels))
	var resultsMu sync.Mutex
	directories := map[string]*newAPIGroupDirectory{}
	slots := make(chan struct{}, upstreamCostConcurrency)
	var wg sync.WaitGroup
	for _, channel := range channels {
		billing, ok := billings[channel.Id]
		if !ok {
			continue
		}
		cacheKey := fmt.Sprintf("%d|%d|%d|%s|%s|%d|%s", channel.Id, ranges.TodayStart, ranges.WeekStart, ranges.Timezone, billing.Kind, billing.UpdatedAt, common.GenerateHMAC(fmt.Sprintf("%s|%s|%s|%t|%t", channel.GetBaseURL(), billing.AccessToken, channel.Key, common.TLSInsecureSkipVerify, channel.GetSetting().TLSInsecureSkipVerify)))
		if !refresh {
			upstreamCostCacheMu.Lock()
			entry, cached := upstreamCostCache[cacheKey]
			upstreamCostCacheMu.Unlock()
			if cached && time.Now().Before(entry.expires) {
				resultsMu.Lock()
				results[channel.Id] = entry.result
				resultsMu.Unlock()
				continue
			}
		}
		var directory *newAPIGroupDirectory
		if billing.Kind == model.UpstreamBillingNewAPI {
			// The panel may host several accounts, each with different read grants.
			scope, _ := common.Marshal([]string{model.UpstreamAddress(channel.GetBaseURL()), channel.GetSetting().Proxy, strconv.Itoa(billing.UpstreamUserId), billing.AccessToken})
			identity := common.GenerateHMAC(string(scope))
			directory = directories[identity]
			if directory == nil {
				directory = &newAPIGroupDirectory{}
				directories[identity] = directory
			}
		}
		wg.Go(func() {
			slots <- struct{}{}
			defer func() { <-slots }()
			cost, err := queryChannelUpstreamCost(ctx, channel, billing, ranges, directory)
			result := UpstreamCostResult{Cost: cost, Err: err, FetchedAt: common.GetTimestamp()}
			ttl := upstreamCostCacheTTL
			if err != nil {
				ttl = upstreamCostErrorCacheTTL
			}
			upstreamCostCacheMu.Lock()
			upstreamCostCache[cacheKey] = upstreamCostCacheEntry{result: result, expires: time.Now().Add(ttl)}
			for key, entry := range upstreamCostCache {
				if time.Now().After(entry.expires) {
					delete(upstreamCostCache, key)
				}
			}
			upstreamCostCacheMu.Unlock()
			resultsMu.Lock()
			results[channel.Id] = result
			resultsMu.Unlock()
		})
	}
	wg.Wait()
	return results
}

// UpstreamAccountForecast says how long an upstream account's balance lasts
// at its recent spending. Channels on the same upstream address share one
// sub2api account; new-api accounts are also told apart by user id.
type UpstreamAccountForecast struct {
	AccountId   string `json:"account_id,omitempty"`
	AccountName string `json:"account_name,omitempty"`
	Kind        string `json:"kind"`
	BaseURL     string `json:"base_url"`
	ChannelIds  []int  `json:"channel_ids"`
	// Balance and DailySpend are in the upstream's dollars.
	Balance    float64 `json:"balance"`
	DailySpend float64 `json:"daily_spend"`
	// DaysLeft is nil when nothing was spent recently.
	DaysLeft *float64 `json:"days_left"`
	// Low is set when the balance is used up or lasts less than a day.
	Low bool `json:"low"`
}

func (forecast *UpstreamAccountForecast) setSpendForecast(spent float64, ranges UpstreamCostRanges) {
	elapsedDays := float64(ranges.Now-ranges.YesterdayStart) / 86400
	if elapsedDays > 0 {
		forecast.DailySpend = spent / elapsedDays
	}
	if forecast.DailySpend > 0 {
		daysLeft := max(forecast.Balance, 0) / forecast.DailySpend
		forecast.DaysLeft = &daysLeft
	}
	forecast.Low = forecast.Balance <= 0 || (forecast.DaysLeft != nil && *forecast.DaysLeft < 1)
}

// UpstreamForecastKey keeps different billing users on the same panel separate.
// This identifier is internal. Only an opaque reference reaches the dashboard.
func UpstreamForecastKey(channel *model.Channel, billing model.ChannelUpstreamBilling) string {
	key := billing.Provider() + "|" + model.UpstreamAddress(channel.GetBaseURL())
	if billing.Provider() == model.UpstreamBillingNewAPI || billing.PasswordLogin() {
		key += "|" + strconv.Itoa(billing.UpstreamUserId)
	}
	return key
}

// ForecastUpstreamAccounts groups the channels that were read successfully by
// upstream account. The daily spend averages yesterday and today so far.
func ForecastUpstreamAccounts(channels []*model.Channel, billings map[int]model.ChannelUpstreamBilling, results map[int]UpstreamCostResult, ranges UpstreamCostRanges) []UpstreamAccountForecast {
	forecasts := make([]UpstreamAccountForecast, 0)
	index := make(map[string]int)
	spent := make(map[string]float64)
	for _, channel := range channels {
		result, ok := results[channel.Id]
		billing := billings[channel.Id]
		if !ok || result.Err != nil || result.Cost.Balance == nil {
			continue
		}
		address := model.UpstreamAddress(channel.GetBaseURL())
		key := UpstreamForecastKey(channel, billing)
		position, seen := index[key]
		if !seen {
			position = len(forecasts)
			index[key] = position
			forecasts = append(forecasts, UpstreamAccountForecast{
				Kind:       billing.Provider(),
				BaseURL:    address,
				ChannelIds: []int{},
				Balance:    *result.Cost.Balance,
			})
		}
		forecasts[position].ChannelIds = append(forecasts[position].ChannelIds, channel.Id)
		spent[key] += result.Cost.Today + result.Cost.Yesterday
	}
	for key, position := range index {
		forecast := &forecasts[position]
		slices.Sort(forecast.ChannelIds)
		forecast.setSpendForecast(spent[key], ranges)
	}
	slices.SortFunc(forecasts, func(a, b UpstreamAccountForecast) int {
		return cmp.Compare(a.ChannelIds[0], b.ChannelIds[0])
	})
	return forecasts
}
