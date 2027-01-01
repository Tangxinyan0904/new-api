package controller

import (
	"cmp"
	"context"
	"encoding/hex"
	"errors"
	"maps"
	"net/url"
	"slices"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/shopspring/decimal"
)

type upstreamChargeShare struct {
	AccountRef string                    `json:"account_ref"`
	UsdRate    float64                   `json:"usd_rate"`
	Today      channelUpstreamCostAmount `json:"today"`
	Yesterday  channelUpstreamCostAmount `json:"yesterday"`
	Week       channelUpstreamCostAmount `json:"week"`
}

type costAccount struct {
	service.UpstreamAccountForecast
	Ref            string          `json:"ref"`
	LastSuccess    int64           `json:"last_success_at,omitempty"`
	MissingBalance bool            `json:"missing_balance,omitempty"`
	Error          *common.Message `json:"error,omitempty"`
}

type channelCostReport struct {
	Channels []channelUpstreamCostItem `json:"channels"`
	Accounts []costAccount             `json:"accounts"`
}

// Raw upstream bodies and transport errors may contain credentials or URLs.
// Keep only fixed message keys and known numeric HTTP statuses in snapshots.
func upstreamCollectionError(err error) *common.Message {
	if err == nil {
		return nil
	}
	if msg, ok := errors.AsType[*common.Message](err); ok {
		if len(msg.Params) == 0 {
			return common.NewMessage(msg.Key)
		}
		if code, ok := msg.Params["status"].(int); ok && code >= 100 && code <= 599 {
			return common.NewMessage("Upstream billing request failed (HTTP {{status}}).", map[string]any{"status": code})
		}
	}
	return common.NewMessage("Failed to read the upstream bill.")
}

func newCostAccount(ref, id, name, kind, address string) *costAccount {
	// Only the origin is needed as a label. Channel URLs may have private paths.
	origin := ""
	if u, err := url.Parse(address); err == nil && u.Host != "" && (u.Scheme == "http" || u.Scheme == "https") {
		origin = u.Scheme + "://" + u.Host
	}
	return &costAccount{Ref: ref, MissingBalance: true, UpstreamAccountForecast: service.UpstreamAccountForecast{
		AccountId: id, AccountName: name, Kind: kind, BaseURL: origin, ChannelIds: []int{},
	}}
}

func (a *costAccount) setBalance(v service.UpstreamAccountForecast) {
	a.MissingBalance = false
	a.Balance, a.DailySpend, a.DaysLeft, a.Low = v.Balance, v.DailySpend, v.DaysLeft, v.Low
}

// Resolve shared-account precedence before making any requests. This is the
// only upstream read path for reports; dashboard and sidebar GETs only read DB.
func (catalog costCatalog) collectUpstream(ctx context.Context, ranges service.UpstreamCostRanges, previous []costAccount) (channelCostReport, error) {
	report := channelCostReport{Channels: []channelUpstreamCostItem{}, Accounts: []costAccount{}}
	linked := sharedBillingByChannel(catalog.accounts)
	direct := maps.Clone(catalog.billings)
	for id := range linked {
		delete(direct, id)
	}
	ids := append(slices.Collect(maps.Keys(direct)), slices.Collect(maps.Keys(linked))...)
	slices.Sort(ids)
	if len(ids) == 0 {
		return report, nil
	}
	var channels []*model.Channel
	for chunk := range slices.Chunk(ids, 200) {
		var part []*model.Channel
		if err := model.DB.WithContext(ctx).Where("id IN ?", chunk).Order("id").Find(&part).Error; err != nil {
			return report, err
		}
		channels = append(channels, part...)
	}
	results := service.QueryChannelUpstreamCosts(ctx, channels, direct, ranges, true)
	forecasts := service.ForecastUpstreamAccounts(channels, direct, results, ranges)
	shared, sharedForecasts := service.QuerySharedBillingCosts(ctx, catalog.accounts, channels, ranges, true)
	maps.Copy(results, shared)
	accounts := make(map[string]*costAccount)
	for _, a := range catalog.accounts {
		if len(a.ChannelIds) == 0 {
			continue
		}
		account := newCostAccount(a.Id, a.Id, a.Name, a.Kind, a.PanelURL)
		account.ChannelIds = slices.Clone(a.ChannelIds)
		accounts[a.Id] = account
	}
	for _, f := range sharedForecasts {
		if a := accounts[f.AccountId]; a != nil {
			a.setBalance(f)
		}
	}
	legacy := make(map[int]string, len(direct))
	for _, ch := range channels {
		b, ok := direct[ch.Id]
		if !ok {
			continue
		}
		ref := "direct-" + hex.EncodeToString(common.Sha256Raw([]byte(service.UpstreamForecastKey(ch, b))))
		legacy[ch.Id] = ref
		if accounts[ref] == nil {
			accounts[ref] = newCostAccount(ref, "", "", b.Provider(), ch.GetBaseURL())
		}
		accounts[ref].ChannelIds = append(accounts[ref].ChannelIds, ch.Id)
	}
	for _, f := range forecasts {
		if len(f.ChannelIds) > 0 {
			accounts[legacy[f.ChannelIds[0]]].setBalance(f)
		}
	}
	common.OptionMapRWMutex.RLock()
	unit := common.QuotaPerUnit
	common.OptionMapRWMutex.RUnlock()
	for _, ch := range channels {
		id := ch.Id
		result, ok := results[id]
		if !ok {
			continue
		}
		item := channelUpstreamCostItem{ChannelId: id, FetchedAt: result.FetchedAt, Error: upstreamCollectionError(result.Err)}
		portions := result.Shares
		if view := linked[id]; view != nil {
			item.Kind = view.Kind
		} else {
			b := direct[id]
			item.Kind = b.Provider()
			portions = []service.AccountCostShare{{AccountID: legacy[id], Cost: result.Cost, Rate: b.UsdRate, Err: result.Err}}
		}
		coverageError := item.Error != nil && !slices.ContainsFunc(portions, func(s service.AccountCostShare) bool { return s.Err != nil })
		for _, p := range portions {
			a := accounts[p.AccountID]
			if a == nil {
				continue
			}
			if p.Err != nil {
				a.Error = upstreamCollectionError(p.Err)
			}
			if item.Error != nil {
				// Incomplete or ambiguous key coverage invalidates the whole channel.
				// Do not add a partial upstream charge to its fallback estimate.
				if a.Error == nil && coverageError {
					a.Error = item.Error
				}
				continue
			}
			if group := p.Cost.GroupRate; group != nil && len(portions) == 1 && p.Rate > 0 && p.Rate <= maxUpstreamUsdRate {
				// The bill already includes the group price. Convert it only for
				// the expected margin, never multiply actual expenses by it again.
				expected := decimal.NewFromFloat(group.Ratio).Mul(decimal.NewFromFloat(p.Rate)).InexactFloat64()
				if operation_setting.IsValidChannelCostRatio(expected) {
					item.GroupRate = &channelCostGroupRate{Name: group.Name, Ratio: group.Ratio, UsdRate: p.Rate, CostRatio: expected}
				}
			}
			part := upstreamChargeShare{AccountRef: p.AccountID, UsdRate: p.Rate}
			for _, v := range []struct {
				usd          float64
				share, total *channelUpstreamCostAmount
			}{
				{p.Cost.Today, &part.Today, &item.Today}, {p.Cost.Yesterday, &part.Yesterday, &item.Yesterday}, {p.Cost.Week, &part.Week, &item.Week},
			} {
				v.share.Usd = v.usd
				v.share.Quota = v.usd * p.Rate * unit
				v.total.Usd += v.usd
				v.total.Quota += v.share.Quota
			}
			item.Shares = append(item.Shares, part)
		}
		report.Channels = append(report.Channels, item)
	}
	prior := make(map[string]costAccount, len(previous))
	for _, a := range previous {
		prior[a.Ref] = a
	}
	for ref, a := range accounts {
		if a.Error == nil {
			a.LastSuccess = ranges.Now
		} else if old, ok := prior[ref]; ok {
			a.LastSuccess = old.LastSuccess
			if !old.MissingBalance {
				a.setBalance(old.UpstreamAccountForecast)
			}
		}
		report.Accounts = append(report.Accounts, *a)
	}
	slices.SortFunc(report.Accounts, func(a, b costAccount) int {
		if a.Low != b.Low {
			if a.Low {
				return -1
			}
			return 1
		}
		if a.DaysLeft != nil && b.DaysLeft != nil {
			if c := cmp.Compare(*a.DaysLeft, *b.DaysLeft); c != 0 {
				return c
			}
		}
		if a.DaysLeft != nil && b.DaysLeft == nil {
			return -1
		}
		if a.DaysLeft == nil && b.DaysLeft != nil {
			return 1
		}
		return cmp.Compare(a.Ref, b.Ref)
	})
	return report, nil
}
