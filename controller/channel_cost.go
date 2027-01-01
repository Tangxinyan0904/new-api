package controller

import (
	"cmp"
	"context"
	"errors"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/QuantumNous/new-api/setting/ratio_setting"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

const (
	channelCostChannelRatiosOption = "channel_cost_setting.channel_ratios"
	channelCostMarginAlertOption   = "channel_cost_setting.margin_alert_points"
	// channelCostMaxRangeSeconds is how far back the page may ask; the rollup
	// task keeps at least this much.
	channelCostMaxRangeSeconds = 9 * 24 * 3600
)

// channelCostSettingMu serializes read-modify-write updates of the ratios.
var channelCostSettingMu sync.Mutex

type channelCostChannel struct {
	Id     int    `json:"id"`
	Name   string `json:"name"`
	Type   int    `json:"type"`
	Status int    `json:"status"`
	// Ratio is the channel's cost ratio, shared by all its groups; nil means
	// none was entered.
	Ratio *float64 `json:"ratio"`
	// UpstreamBilling is set when the cost is read from the upstream's bill.
	UpstreamBilling *channelUpstreamBillingView `json:"upstream_billing"`
	// NewAPILogin is set when a new-api login is saved for the channel's
	// upstream address.
	NewAPILogin *channelNewAPILoginView `json:"newapi_login"`
	Today       model.ChannelCostUsage  `json:"today"`
	Yesterday   model.ChannelCostUsage  `json:"yesterday"`
	Week        model.ChannelCostUsage  `json:"week"`
}

type channelUpstreamBillingView struct {
	Kind        string              `json:"kind"`
	UsdRate     float64             `json:"usd_rate"`
	AuthMethod  string              `json:"auth_method"`
	HasPassword bool                `json:"has_password"`
	AccountId   string              `json:"account_id,omitempty"`
	AccountName string              `json:"account_name,omitempty"`
	Accounts    []billingAccountRef `json:"accounts,omitempty"`
}

type billingAccountRef struct {
	Id      string  `json:"id"`
	Name    string  `json:"name"`
	Kind    string  `json:"kind"`
	UsdRate float64 `json:"usd_rate"`
}

// An explicit assignment takes precedence over the channel's saved billing
// method. Unlinking restores that method without copying or rewriting secrets.
func sharedBillingByChannel(accounts []model.UpstreamBillingAccount) map[int]*channelUpstreamBillingView {
	members := make(map[int]*channelUpstreamBillingView)
	for _, a := range accounts {
		for _, channelID := range a.ChannelIds {
			view := members[channelID]
			if view == nil {
				view = &channelUpstreamBillingView{Kind: a.Kind, UsdRate: a.UsdRate, AuthMethod: "account", AccountId: a.Id, AccountName: a.Name}
				members[channelID] = view
			} else {
				view.AccountId, view.AccountName, view.UsdRate = "", "", 0
				if view.Kind != a.Kind {
					view.Kind = "mixed"
				}
			}
			view.Accounts = append(view.Accounts, billingAccountRef{Id: a.Id, Name: a.Name, Kind: a.Kind, UsdRate: a.UsdRate})
		}
	}
	return members
}

// channelNewAPILoginView is the new-api login of an upstream address without
// the access token.
type channelNewAPILoginView struct {
	UpstreamUserId int `json:"upstream_user_id"`
	// SharedWith are the other channels on the address that read their bill
	// with this login.
	SharedWith []channelCostChannelRef `json:"shared_with"`
}

type channelCostChannelRef struct {
	Id   int    `json:"id"`
	Name string `json:"name"`
}

type channelCostGroup struct {
	Name string `json:"name"`
	// Ratio is the group's configured ratio; nil when it has none.
	Ratio    *float64             `json:"ratio"`
	Channels []channelCostChannel `json:"channels"`
}

// channelCostTimezonePattern accepts IANA time zone names such as
// Asia/Shanghai or Etc/GMT-8.
var channelCostTimezonePattern = regexp.MustCompile(`^[A-Za-z0-9_+/-]{1,64}$`)

// channelCostRanges reads the range starts the client sent in its own time
// zone, and the time zone name when there is one.
func channelCostRanges(c *gin.Context) (service.UpstreamCostRanges, bool) {
	todayStart, errToday := strconv.ParseInt(c.Query("today_start"), 10, 64)
	yesterdayStart, errYesterday := strconv.ParseInt(c.Query("yesterday_start"), 10, 64)
	weekStart, errWeek := strconv.ParseInt(c.Query("week_start"), 10, 64)
	timezone := c.Query("timezone")
	now := common.GetTimestamp()
	if errToday != nil || errYesterday != nil || errWeek != nil ||
		weekStart > yesterdayStart || yesterdayStart > todayStart || todayStart > now ||
		now-weekStart > channelCostMaxRangeSeconds ||
		(timezone != "" && !channelCostTimezonePattern.MatchString(timezone)) {
		common.ApiErrorT(c, "Invalid parameters")
		return service.UpstreamCostRanges{}, false
	}
	return service.UpstreamCostRanges{
		TodayStart:     todayStart,
		YesterdayStart: yesterdayStart,
		WeekStart:      weekStart,
		Now:            now,
		Timezone:       timezone,
	}, true
}

// The dashboard uses the published snapshot. Explicit range parameters from
// older clients remain supported for the local hourly totals only.
func GetChannelCostStats(c *gin.Context) {
	if !c.Request.URL.Query().Has("today_start") && !c.Request.URL.Query().Has("week_start") && !c.Request.URL.Query().Has("yesterday_start") {
		getCostDashboard(c)
		return
	}
	ranges, ok := channelCostRanges(c)
	if !ok {
		return
	}
	totals, err := model.GetChannelCostTotals(ranges.WeekStart, ranges.YesterdayStart, ranges.TodayStart)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	catalog, err := loadCostCatalog(c.Request.Context())
	if err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccess(c, catalog.dashboard(totals))
}

type costCatalog struct {
	channels []model.Channel
	billings map[int]model.ChannelUpstreamBilling
	accounts []model.UpstreamBillingAccount
	ratios   map[int]float64
}

func loadCostCatalog(ctx context.Context) (costCatalog, error) {
	var catalog costCatalog
	if err := model.DB.WithContext(ctx).Select("id", "name", "type", "status", "group", "base_url").Order("id").Find(&catalog.channels).Error; err != nil {
		return catalog, err
	}
	var err error
	catalog.billings, err = model.GetChannelUpstreamBillings()
	if err != nil {
		return catalog, err
	}
	catalog.accounts, err = model.GetUpstreamBillingAccounts()
	catalog.ratios = currentChannelCostSetting().ChannelRatios
	return catalog, err
}

func (catalog costCatalog) dashboard(totals map[model.ChannelCostKey]*model.ChannelCostTotals) costDashboard {
	channels, channelRatios, billings, accounts := catalog.channels, catalog.ratios, catalog.billings, catalog.accounts
	accountByChannel := sharedBillingByChannel(accounts)
	channelsById := make(map[int]model.Channel, len(channels))
	available := make([]channelCostChannelRef, 0, len(channels))
	members := make(map[model.ChannelCostKey]bool)
	for _, channel := range channels {
		channelsById[channel.Id] = channel
		available = append(available, channelCostChannelRef{Id: channel.Id, Name: channel.Name})
		groups := channel.GetGroups()
		if _, direct := billings[channel.Id]; len(groups) == 0 && (direct || accountByChannel[channel.Id] != nil) {
			// A newly linked channel can already have upstream usage before it
			// has served a local group. Keep its allocated share in the totals.
			members[model.ChannelCostKey{ChannelId: channel.Id}] = true
		}
		for _, group := range groups {
			if group != "" {
				members[model.ChannelCostKey{Group: group, ChannelId: channel.Id}] = true
			}
		}
	}
	// New-api channels on one upstream address share a login; the dialog of
	// any channel there offers it.
	newAPIChannels := make(map[string][]channelCostChannelRef)
	for _, channel := range channels {
		billing, ok := billings[channel.Id]
		address := model.UpstreamAddress(channel.GetBaseURL())
		if ok && billing.Kind == model.UpstreamBillingNewAPI && model.UpstreamAddress(billing.BaseURL) == address {
			newAPIChannels[address] = append(newAPIChannels[address], channelCostChannelRef{Id: channel.Id, Name: channel.Name})
		}
	}
	newAPILogins := make(map[int]*channelNewAPILoginView)
	for _, channel := range channels {
		address := model.UpstreamAddress(channel.GetBaseURL())
		login := model.NewAPIUpstreamLogin(billings, address)
		if address == "" || login == nil {
			continue
		}
		view := &channelNewAPILoginView{UpstreamUserId: login.UpstreamUserId, SharedWith: []channelCostChannelRef{}}
		for _, other := range newAPIChannels[address] {
			if other.Id != channel.Id {
				view.SharedWith = append(view.SharedWith, other)
			}
		}
		newAPILogins[channel.Id] = view
	}
	// Usage counts even if the channel has left the group. Deleted channels
	// are left out.
	for key := range totals {
		if _, ok := channelsById[key.ChannelId]; ok {
			members[key] = true
		}
	}

	groupRatios := ratio_setting.GetGroupRatioCopy()
	groupsByName := make(map[string]*channelCostGroup)
	for key := range members {
		group := groupsByName[key.Group]
		if group == nil {
			group = &channelCostGroup{Name: key.Group, Channels: []channelCostChannel{}}
			if ratio, ok := groupRatios[key.Group]; ok {
				group.Ratio = &ratio
			}
			groupsByName[key.Group] = group
		}
		channel := channelsById[key.ChannelId]
		item := channelCostChannel{Id: channel.Id, Name: channel.Name, Type: channel.Type, Status: channel.Status}
		if ratio, ok := channelRatios[key.ChannelId]; ok {
			item.Ratio = &ratio
		}
		if shared := accountByChannel[key.ChannelId]; shared != nil {
			item.UpstreamBilling = shared
		} else if billing, ok := billings[key.ChannelId]; ok {
			item.UpstreamBilling = &channelUpstreamBillingView{Kind: billing.Provider(), UsdRate: billing.UsdRate, AuthMethod: "token"}
			if billing.PasswordLogin() {
				item.UpstreamBilling.AuthMethod = "password"
				item.UpstreamBilling.HasPassword = billing.AccessToken != "" && model.UpstreamAddress(billing.BaseURL) == model.UpstreamAddress(channel.GetBaseURL())
			}
		}
		item.NewAPILogin = newAPILogins[key.ChannelId]
		if total := totals[key]; total != nil {
			item.Today, item.Yesterday, item.Week = total.Today, total.Yesterday, total.Week
		}
		group.Channels = append(group.Channels, item)
	}

	// Busiest first: groups and their channels by 7-day usage, then by name/id.
	groups := make([]channelCostGroup, 0, len(groupsByName))
	groupWeekQuota := make(map[string]int64, len(groupsByName))
	for _, group := range groupsByName {
		slices.SortFunc(group.Channels, func(a, b channelCostChannel) int {
			if a.Week.Quota != b.Week.Quota {
				return cmp.Compare(b.Week.Quota, a.Week.Quota)
			}
			return cmp.Compare(a.Id, b.Id)
		})
		for _, channel := range group.Channels {
			groupWeekQuota[group.Name] += channel.Week.Quota
		}
		groups = append(groups, *group)
	}
	slices.SortFunc(groups, func(a, b channelCostGroup) int {
		if groupWeekQuota[a.Name] != groupWeekQuota[b.Name] {
			return cmp.Compare(groupWeekQuota[b.Name], groupWeekQuota[a.Name])
		}
		return cmp.Compare(a.Name, b.Name)
	})

	return costDashboard{LogConsumeEnabled: common.LogConsumeEnabled, AvailableChannels: available, Groups: groups}
}

func currentChannelCostSetting() operation_setting.ChannelCostSetting {
	common.OptionMapRWMutex.RLock()
	defer common.OptionMapRWMutex.RUnlock()
	return operation_setting.GetChannelCostSetting()
}

// The threshold affects the cost page only. No upstream collection or
// notification dispatch is needed when it changes.
func UpdateChannelCostMarginAlert(c *gin.Context) {
	var input struct {
		Points float64 `json:"margin_alert_points"`
	}
	if err := c.ShouldBindJSON(&input); err != nil || !operation_setting.ValidMarginAlertPoints(input.Points) {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	value := strconv.FormatFloat(input.Points, 'f', -1, 64)
	if err := model.UpdateOptionsBulk(map[string]string{channelCostMarginAlertOption: value}); err != nil {
		common.ApiError(c, err)
		return
	}
	recordManageAudit(c, "option.update", map[string]any{"key": channelCostMarginAlertOption})
	common.ApiSuccess(c, nil)
}

type channelCostRatioRequest struct {
	Ratio *float64 `json:"ratio"`
}

// UpdateChannelCostRatio sets a channel's cost ratio, or clears it when ratio
// is null so the channel's usage counts as cost.
func UpdateChannelCostRatio(c *gin.Context) {
	channelId, err := strconv.Atoi(c.Param("id"))
	if err != nil || channelId <= 0 {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	var request channelCostRatioRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	if request.Ratio != nil && !operation_setting.IsValidChannelCostRatio(*request.Ratio) {
		common.ApiErrorT(c, "Cost ratio must be between 0 and {{max}}", map[string]any{"max": operation_setting.MaxChannelCostRatio})
		return
	}
	channelCostSettingMu.Lock()
	defer channelCostSettingMu.Unlock()
	ratios := currentChannelCostSetting().ChannelRatios
	if request.Ratio == nil {
		delete(ratios, channelId)
	} else {
		if _, err := model.GetChannelById(channelId, false); err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				common.ApiErrorT(c, "Channel not found")
				return
			}
			common.ApiError(c, err)
			return
		}
		ratios[channelId] = *request.Ratio
	}
	encoded, err := common.Marshal(ratios)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	if err := model.UpdateOptionsBulk(map[string]string{channelCostChannelRatiosOption: string(encoded)}); err != nil {
		common.ApiError(c, err)
		return
	}
	requestCostCollection()
	recordManageAudit(c, "option.update", map[string]any{"key": channelCostChannelRatiosOption})
	common.ApiSuccess(c, nil)
}

// maxUpstreamUsdRate bounds how many of this site's dollars one upstream
// dollar can be set to.
const maxUpstreamUsdRate = 100

// channelUpstreamCostAmount is an upstream charge in the upstream's dollars
// and in this site's quota units.
type channelUpstreamCostAmount struct {
	Usd   float64 `json:"usd"`
	Quota float64 `json:"quota"`
}

type channelCostGroupRate struct {
	Name      string  `json:"name,omitempty"`
	Ratio     float64 `json:"ratio"`
	UsdRate   float64 `json:"usd_rate"`
	CostRatio float64 `json:"cost_ratio"`
}

type channelUpstreamCostItem struct {
	GroupRate *channelCostGroupRate `json:"group_rate,omitempty"`
	ChannelId int                   `json:"channel_id"`
	Kind      string                `json:"kind"`
	// Error says why the upstream could not be read; the amounts are then zero.
	Error     *common.Message           `json:"error"`
	FetchedAt int64                     `json:"fetched_at"`
	Today     channelUpstreamCostAmount `json:"today"`
	Yesterday channelUpstreamCostAmount `json:"yesterday"`
	Week      channelUpstreamCostAmount `json:"week"`
	Shares    []upstreamChargeShare     `json:"shares,omitempty"`
}

// GetChannelUpstreamCosts never contacts an upstream, even when an older
// browser sends refresh=true. The sidebar requests only the low-balance count.
func GetChannelUpstreamCosts(c *gin.Context) {
	countOnly := c.Query("summary") == "true"
	snapshot, err := model.LatestChannelCostSnapshot(c.Request.Context(), countOnly)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	if countOnly {
		var count int
		if snapshot != nil {
			count = snapshot.LowCount
		}
		common.ApiSuccess(c, gin.H{"low_count": count})
		return
	}
	data, err := decodeCostSnapshot(snapshot)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccess(c, data.Upstream)
}

type channelUpstreamBillingRequest struct {
	AuthMethod     string  `json:"auth_method"`
	Username       string  `json:"username"`
	Password       string  `json:"password"`
	Kind           string  `json:"kind"`
	UsdRate        float64 `json:"usd_rate"`
	AccessToken    string  `json:"access_token"`
	UpstreamUserId int     `json:"upstream_user_id"`
}

// UpdateChannelUpstreamBilling sets where a channel's cost is read from. An
// empty kind goes back to the cost ratio. A new-api login is shared by the
// channels on the same upstream address: an access token left empty uses the
// one saved for the address, and a saved login applies to all of them. The
// settings are checked against the upstream first.
func UpdateChannelUpstreamBilling(c *gin.Context) {
	channelId, err := strconv.Atoi(c.Param("id"))
	if err != nil || channelId <= 0 {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	var request channelUpstreamBillingRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	bound, err := model.ChannelHasSharedBillingAccount(channelId)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	if bound {
		common.ApiErrorT(c, "Manage this channel through its shared billing account.")
		return
	}
	if request.Kind == "" {
		if err := model.DeleteChannelUpstreamBilling(channelId); err != nil {
			common.ApiError(c, err)
			return
		}
		requestCostCollection()
		recordManageAudit(c, "channel_cost.upstream_billing", map[string]any{"id": channelId, "kind": "none"})
		common.ApiSuccess(c, nil)
		return
	}
	if request.Kind != model.UpstreamBillingSub2API && request.Kind != model.UpstreamBillingNewAPI {
		common.ApiErrorT(c, "Unsupported upstream type")
		return
	}
	if !(request.UsdRate > 0 && request.UsdRate <= maxUpstreamUsdRate) {
		common.ApiErrorT(c, "The dollar rate must be greater than 0 and at most {{max}}", map[string]any{"max": maxUpstreamUsdRate})
		return
	}
	channel, err := model.GetChannelById(channelId, true)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			common.ApiErrorT(c, "Channel not found")
			return
		}
		common.ApiError(c, err)
		return
	}
	billing := model.ChannelUpstreamBilling{
		ChannelId: channelId,
		Kind:      request.Kind,
		UsdRate:   request.UsdRate,
		UpdatedAt: common.GetTimestamp(),
	}
	if request.AuthMethod != "" && request.AuthMethod != "token" && request.AuthMethod != "password" {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	if request.AuthMethod == "password" {
		billing.Kind = request.Kind + "_password"
		billing.BaseURL = model.UpstreamAddress(channel.GetBaseURL())
		if request.Username == "" && request.Password == "" {
			var saved model.ChannelUpstreamBilling
			if err := model.DB.Where("channel_id = ?", channelId).First(&saved).Error; err != nil || saved.Kind != billing.Kind || model.UpstreamAddress(saved.BaseURL) != billing.BaseURL {
				common.ApiError(c, service.ErrUpstreamPasswordCredentials)
				return
			}
			billing.AccessToken = saved.AccessToken
		} else if err := service.SetUpstreamBillingPassword(&billing, request.Username, request.Password); err != nil {
			common.ApiError(c, err)
			return
		}
	} else if request.Kind == model.UpstreamBillingNewAPI {
		if request.UpstreamUserId <= 0 {
			common.ApiErrorT(c, "Enter your user ID on the upstream")
			return
		}
		billing.UpstreamUserId = request.UpstreamUserId
		billing.BaseURL = channel.GetBaseURL()
		billing.AccessToken = strings.TrimSpace(request.AccessToken)
		if billing.AccessToken == "" {
			// Use the token saved for this address, never one entered for another.
			billings, err := model.GetChannelUpstreamBillings()
			if err != nil {
				common.ApiError(c, err)
				return
			}
			login := model.NewAPIUpstreamLogin(billings, model.UpstreamAddress(billing.BaseURL))
			if login == nil {
				common.ApiErrorT(c, "Enter the system access token of your upstream account")
				return
			}
			billing.AccessToken = login.AccessToken
		}
	}
	if err := service.CheckChannelUpstreamBilling(c.Request.Context(), channel, &billing); err != nil {
		common.ApiError(c, err)
		return
	}
	if err := model.SaveChannelUpstreamBilling(&billing); err != nil {
		common.ApiError(c, err)
		return
	}
	requestCostCollection()
	recordManageAudit(c, "channel_cost.upstream_billing", map[string]any{"id": channelId, "kind": billing.Provider(), "password_login": billing.PasswordLogin()})
	common.ApiSuccess(c, nil)
}
