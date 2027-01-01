package service

import (
	"context"
	"encoding/json"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/setting/operation_setting"
)

// This is an optional, current rate for the dashboard's expected profit.
// A rate lookup failure must never discard a real upstream charge.
type UpstreamGroupRate struct {
	Name  string
	Ratio float64
}

const groupLookupTimeout = 4 * time.Second

// Different panels return either a group name or an object. Decode these
// optional fields separately so a nonstandard extension cannot break billing.
type upstreamKeyGroup struct {
	Group   json.RawMessage `json:"group,omitempty"`
	GroupID json.RawMessage `json:"group_id,omitempty"`
}

func upstreamRate(name string, ratio *float64) *UpstreamGroupRate {
	if ratio == nil || !operation_setting.IsValidChannelCostRatio(*ratio) {
		return nil
	}
	name = strings.TrimSpace(name)
	if len(name) > 256 || strings.IndexFunc(name, unicode.IsControl) >= 0 ||
		strings.HasPrefix(name, "sk-") || strings.HasPrefix(name, model.AccessTokenPrefix) {
		name = ""
	}
	return &UpstreamGroupRate{Name: name, Ratio: *ratio}
}

func canReadChannelGroup(channel *model.Channel) bool {
	_, err := NormalizeBillingPanelURL(channel.GetBaseURL())
	return err == nil && !common.TLSInsecureSkipVerify && !channel.GetSetting().TLSInsecureSkipVerify
}

// The key endpoint resolves account-specific discounts. A temporary peak
// surcharge is not the group's base rate for an entire day or week.
func sub2APIKeyGroupRate(ctx context.Context, channel *model.Channel, key string) *UpstreamGroupRate {
	if !canReadChannelGroup(channel) {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, groupLookupTimeout)
	defer cancel()
	var info struct {
		Object    string   `json:"object"`
		Scope     string   `json:"billing_scope"`
		GroupName string   `json:"group_name"`
		Resolved  *float64 `json:"resolved_rate_multiplier"`
	}
	headers := map[string]string{"Authorization": "Bearer " + key}
	if err := upstreamGet(ctx, channel, "/v1/sub2api/billing?include=group", headers, &info); err != nil || info.Object != "sub2api.key_billing" || info.Scope != "token" {
		return nil
	}
	return upstreamRate(info.GroupName, info.Resolved)
}

// Each collection builds a separate lookup per authorized account. Fetch a
// panel's group list and overrides at most once even for many linked channels.
type billingGroupLookup struct {
	get       func(string, any) error
	userGroup json.RawMessage
	loaded    bool
	rates     map[string]json.RawMessage
	subGroups map[int]sub2APIGroup
}

// A user's token directory and prices may be shared only within one
// collection and one verified panel credential, never across refreshes.
type newAPIGroupDirectory struct {
	once  sync.Once
	keys  []newAPIAccountKey
	rates map[string]json.RawMessage
}

func (d *newAPIGroupDirectory) rate(lookup billingGroupLookup, userID int, name, key string) *UpstreamGroupRate {
	d.once.Do(func() {
		keys, err := listNewAPIAccountKeys(lookup.get)
		if err != nil || len(keys) == 0 {
			return
		}
		lookup.loadNewAPIRates()
		d.keys, d.rates = keys, lookup.rates
	})
	if len(d.rates) == 0 {
		return nil
	}
	matched, err := matchNewAPIAccountKeys(d.keys, userID, map[string]string{name: key})
	if err != nil {
		return nil
	}
	lookup.loaded, lookup.rates = true, d.rates
	return lookup.newAPIRate(matched[0].upstreamKeyGroup)
}

func (l *billingGroupLookup) loadNewAPIRates() {
	l.loaded = true
	var response struct {
		Success bool                       `json:"success"`
		Data    map[string]json.RawMessage `json:"data"`
	}
	if l.get("/api/user/self/groups", &response) == nil && response.Success {
		l.rates = response.Data
	}
}

func (l *billingGroupLookup) newAPIRate(meta upstreamKeyGroup) *UpstreamGroupRate {
	var name *string
	if common.Unmarshal(meta.Group, &name) != nil || name == nil {
		return nil
	}
	group := *name
	if group == "" && common.Unmarshal(l.userGroup, &group) != nil {
		return nil
	}
	if group == "" || group == "auto" {
		return nil
	}
	if !l.loaded {
		l.loadNewAPIRates()
	}
	var entry struct {
		Ratio *float64 `json:"ratio"`
	}
	if common.Unmarshal(l.rates[group], &entry) != nil {
		return nil
	}
	return upstreamRate(group, entry.Ratio)
}

type sub2APIGroup struct {
	ID   int      `json:"id"`
	Name string   `json:"name"`
	Rate *float64 `json:"rate_multiplier"`
}

func (l *billingGroupLookup) sub2APIRate(meta upstreamKeyGroup) *UpstreamGroupRate {
	var group sub2APIGroup
	var id int
	if len(meta.Group) > 0 && common.Unmarshal(meta.Group, &group) != nil {
		return nil
	}
	if len(meta.GroupID) > 0 && common.Unmarshal(meta.GroupID, &id) != nil {
		return nil
	}
	if id == 0 {
		id = group.ID
	}
	if id <= 0 || (group.ID != 0 && group.ID != id) {
		return nil
	}
	if !l.loaded {
		l.loaded = true
		var response struct {
			Code *int                       `json:"code"`
			Data map[string]json.RawMessage `json:"data"`
		}
		if l.get("/api/v1/groups/rates", &response) != nil || response.Code == nil || *response.Code != 0 {
			return nil
		}
		l.rates = response.Data
		// The upstream explicitly returns null for an account with no overrides.
		if l.rates == nil {
			l.rates = map[string]json.RawMessage{}
		}
	}
	if l.rates == nil {
		return nil
	}
	if group.Rate == nil && l.subGroups == nil {
		l.subGroups = map[int]sub2APIGroup{}
		var available struct {
			Code *int           `json:"code"`
			Data []sub2APIGroup `json:"data"`
		}
		if l.get("/api/v1/groups/available", &available) == nil && available.Code != nil && *available.Code == 0 {
			for _, g := range available.Data {
				l.subGroups[g.ID] = g
			}
		}
	}
	if g, ok := l.subGroups[id]; ok && group.Rate == nil {
		group = g
	}
	if raw, found := l.rates[strconv.Itoa(id)]; found {
		var override *float64
		if common.Unmarshal(raw, &override) != nil {
			return nil
		}
		return upstreamRate(group.Name, override)
	}
	return upstreamRate(group.Name, group.Rate)
}
