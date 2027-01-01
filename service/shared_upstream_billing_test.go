package service

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestSharedUpstreamAccountAllocatesOnlyVerifiedKeys(t *testing.T) {
	t.Setenv("CRYPTO_SECRET", "shared-report-test")
	const first = "same-fixture-A-tail"
	const second = "same-fixture-B-tail" // same visible mask, separate keys
	const unowned = "same-fixture-C-tail"
	for _, provider := range []string{model.UpstreamBillingNewAPI, model.UpstreamBillingSub2API} {
		t.Run(provider, func(t *testing.T) {
			var logins, stats, reveals, lists, groupReads atomic.Int32
			var rateLimited atomic.Bool
			var collision atomic.Bool
			p := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				data, err := io.ReadAll(r.Body)
				if !assert.NoError(t, err) {
					return
				}
				wire := r.URL.String() + fmt.Sprint(r.Header) + string(data)
				for _, secret := range []string{first, second, unowned} {
					assert.NotContains(t, wire, secret)
				}
				if !strings.HasSuffix(r.URL.Path, "login") {
					assert.NotContains(t, wire, "fixture-password")
				}
				var answer any
				switch r.URL.Path {
				case "/api/status":
					answer = map[string]any{"success": true, "data": map[string]any{"quota_per_unit": 100}}
				case "/api/user/login", "/api/v1/auth/login":
					logins.Add(1)
					assert.Contains(t, string(data), "fixture-password")
					answer = map[string]any{"success": true, "code": 0, "data": map[string]any{"user": map[string]int{"id": 5}, "access_token": "test-bearer"}}
				case "/api/user/self", "/api/v1/auth/me":
					assert.Equal(t, "Bearer test-bearer", r.Header.Get("Authorization"))
					answer = map[string]any{"success": true, "code": 0, "data": map[string]int{"id": 5, "quota": 1000, "balance": 10}}
				case "/api/token/", "/api/v1/keys":
					lists.Add(1)
					name := "B"
					if collision.Load() {
						name = "A"
					}
					items := []newAPIAccountKey{{ID: 81, UserID: 5, Name: "A", Key: first}, {ID: 82, UserID: 5, Name: name, Key: second}}
					if provider == model.UpstreamBillingNewAPI {
						for i := range items {
							items[i].Key = model.MaskTokenKey(items[i].Key)
							items[i].Group = []byte(`"Pro"`)
						}
					} else {
						items[0].GroupID = []byte("17")
						items[1].GroupID = []byte("18")
					}
					answer = map[string]any{"success": true, "code": 0, "data": map[string]any{"page": 1, "pages": 1, "total": 2, "items": items}}
				case "/api/user/self/groups":
					groupReads.Add(1)
					assert.Equal(t, "Bearer test-bearer", r.Header.Get("Authorization"))
					answer = map[string]any{"success": true, "data": map[string]any{"Pro": map[string]float64{"ratio": .3, "original_ratio": 1}}}
				case "/api/v1/groups/rates":
					groupReads.Add(1)
					answer = map[string]any{"code": 0, "data": map[string]float64{"18": .7}}
				case "/api/v1/groups/available":
					answer = map[string]any{"code": 0, "data": []map[string]any{{"id": 17, "name": "Pro", "rate_multiplier": .3}}}
				case "/api/token/batch/keys":
					reveals.Add(1)
					if rateLimited.Load() {
						w.WriteHeader(429)
						return
					}
					var request struct {
						Ids []int `json:"ids"`
					}
					if !assert.NoError(t, common.Unmarshal(data, &request)) {
						return
					}
					assert.NotEmpty(t, request.Ids)
					assert.Subset(t, []int{81, 82}, request.Ids)

					answer = map[string]any{"success": true, "data": map[string]any{"keys": map[string]string{"81": first, "82": second}}}
				case "/api/log/self/stat":
					stats.Add(1)
					assert.Equal(t, "5", r.Header.Get("New-Api-User"))
					name := r.URL.Query().Get("token_name")
					quota, ok := map[string]int{"A": 400, "B": 900}[name]
					assert.True(t, ok)
					answer = map[string]any{"success": true, "data": map[string]int{"quota": quota}}
				case "/api/v1/usage/stats":
					stats.Add(1)
					sum, ok := map[string]int{"81": 4, "82": 9}[r.URL.Query().Get("api_key_id")]
					assert.True(t, ok)
					answer = map[string]any{"code": 0, "data": map[string]int{"total_actual_cost": sum}}
				default:
					t.Errorf("unexpected upstream path %s", r.URL.Path)
					w.WriteHeader(404)
					return
				}
				b, err := common.Marshal(answer)
				if assert.NoError(t, err) {
					_, _ = w.Write(b)
				}
			}))
			defer p.Close()
			oldHTTP := httpClient
			httpClient = p.Client()
			defer func() { httpClient = oldHTTP }()
			// These operator-supplied panel credentials must never be sent to either
			// channel's own relay URL, including when only the channel address changes.
			alias1, alias2 := "https://alias-a.invalid", "https://alias-b.invalid"
			channels := []*model.Channel{{Id: 7, Key: first, BaseURL: &alias1}, {Id: 9, Key: first + "\n" + second, BaseURL: &alias2}}
			a := model.UpstreamBillingAccount{Id: "fixture-account", Name: "Test", Kind: provider, PanelURL: p.URL, UsdRate: 1, ChannelIds: []int{9, 7}}
			require.NoError(t, SetSharedBillingPassword(&a, "fixture-user", "fixture-password"))
			assert.NotContains(t, a.Credential, "fixture-password")
			ctx := context.Background()
			require.NoError(t, CheckSharedBillingAccount(ctx, &a, nil), "can add an unlinked account")
			require.Equal(t, 5, a.UpstreamUserId)
			require.NoError(t, CheckSharedBillingAccount(ctx, &a, channels))
			r := UpstreamCostRanges{TodayStart: 172800, YesterdayStart: 86400, WeekStart: 0, Now: 216000, Timezone: "UTC"}
			stats.Store(0)
			read := func(refresh bool) (map[int]UpstreamCostResult, []UpstreamAccountForecast) {
				return QuerySharedBillingCosts(ctx, []model.UpstreamBillingAccount{a}, channels, r, refresh)
			}
			results, forecasts := read(false)
			for _, id := range []int{7, 9} {
				require.NoError(t, results[id].Err)
			}
			require.Len(t, forecasts, 1)
			assert.Equal(t, []int{7, 9}, forecasts[0].ChannelIds)
			assert.Equal(t, 10., forecasts[0].Balance)
			assert.Equal(t, "Test", forecasts[0].AccountName)
			assert.Equal(t, 2., results[7].Cost.Today)
			require.Len(t, results[7].Shares, 1)
			assert.Equal(t, &UpstreamGroupRate{Name: "Pro", Ratio: .3}, results[7].Shares[0].Cost.GroupRate)
			assert.Nil(t, results[9].Shares[0].Cost.GroupRate, "do not pick a single key for a multi-key channel")
			assert.EqualValues(t, 1, groupReads.Load(), "only the collector requests the account's group prices")
			assert.Equal(t, 11., results[9].Cost.Today)
			assert.Equal(t, float64(26)/1.5, forecasts[0].DailySpend)
			assert.EqualValues(t, 6, stats.Load())
			assert.EqualValues(t, 1, logins.Load())
			read(false)
			assert.EqualValues(t, 1, groupReads.Load(), "cached reports include the group rate")
			assert.EqualValues(t, 6, stats.Load())
			if provider == model.UpstreamBillingNewAPI {
				before := lists.Load()
				read(true)
				require.NoError(t, CheckSharedBillingAccount(ctx, &a, channels))
				assert.EqualValues(t, before+2, lists.Load(), "refresh and editing both re-check the listing")
				assert.EqualValues(t, 1, reveals.Load(), "save, refresh and edit reuse a positive proof in the same session")
				copy := a
				copy.Id = "different-principal"
				require.NoError(t, SetSharedBillingPassword(&copy, "fixture-user", "fixture-password"))
				rateLimited.Store(true)
				assert.ErrorIs(t, CheckSharedBillingAccount(ctx, &copy, channels), errBillingKeyRateLimit, "proof never crosses an account session")
				rateLimited.Store(false)
			}
			channels[1].Key = unowned
			bad, badForecasts := read(false)
			assert.Error(t, bad[9].Err)
			require.Len(t, badForecasts, 1)
			assert.Equal(t, []int{7}, badForecasts[0].ChannelIds)
			assert.NoError(t, bad[7].Err)
			channels[1].Key = first + "\n" + second
			if provider == model.UpstreamBillingNewAPI {
				collision.Store(true)
				failed, _ := read(true)
				assert.Error(t, failed[9].Err, "two upstream keys share a statistics name")
				collision.Store(false)
				cached, _ := read(false)
				assert.Error(t, cached[9].Err)
				recovered, _ := read(true)
				assert.NoError(t, recovered[9].Err)
			}
			copied := a
			copied.Id = "other"
			require.ErrorIs(t, CheckSharedBillingAccount(ctx, &copied, nil), ErrUpstreamPasswordCredentials)
			copied = a
			copied.PanelURL += "/another-mount"
			require.ErrorIs(t, CheckSharedBillingAccount(ctx, &copied, nil), ErrUpstreamPasswordCredentials)
			copied = a
			if provider == model.UpstreamBillingNewAPI {
				copied.Kind = model.UpstreamBillingSub2API
			} else {
				copied.Kind = model.UpstreamBillingNewAPI
			}
			require.ErrorIs(t, CheckSharedBillingAccount(ctx, &copied, nil), ErrUpstreamPasswordCredentials)
		})
	}
}

func TestSharedPanelAddressAndLoginRedirect(t *testing.T) {
	good, err := NormalizeBillingPanelURL(" https://Panel.Example:443/mounted/ ")
	require.NoError(t, err)
	assert.Equal(t, "https://panel.example/mounted", good)
	for _, s := range []string{"http://panel.example", "https://u:p@panel.example", "https://panel.example/../a", "https://panel.example/a/%2e", "https://panel.example//", "https://panel.example?", "https://panel.example#", "https://panel.example:65536"} {
		_, err := NormalizeBillingPanelURL(s)
		assert.Error(t, err, s)
	}
	t.Setenv("CRYPTO_SECRET", "redirect-binding")
	var hits atomic.Int32
	other := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hits.Add(1) }))
	defer other.Close()
	panel := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, other.URL, http.StatusTemporaryRedirect)
	}))
	defer panel.Close()
	oldHTTP := httpClient
	httpClient = panel.Client()
	defer func() { httpClient = oldHTTP }()
	a := model.UpstreamBillingAccount{Id: "redirect-test", PanelURL: panel.URL, Kind: model.UpstreamBillingSub2API}
	require.NoError(t, SetSharedBillingPassword(&a, "user", "fixture"))
	assert.Error(t, CheckSharedBillingAccount(context.Background(), &a, nil))
	assert.Zero(t, hits.Load())
}

func TestSharedBillingCombinesMultipleAccountsOnOneChannel(t *testing.T) {
	t.Setenv("CRYPTO_SECRET", "test-multiple-user-panels")
	var overlapping atomic.Bool
	var offline atomic.Bool
	panel := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		uid := 11
		if r.Header.Get("Authorization") == "Bearer login-B" {
			uid = 12
		}
		var response any
		switch r.URL.Path {
		case "/api/v1/auth/login":
			var login struct {
				Email string `json:"email"`
			}
			if !assert.NoError(t, common.DecodeJson(r.Body, &login)) {
				return
			}
			if login.Email == "userB" {
				uid = 12
			}
			tok := map[int]string{11: "login-A", 12: "login-B"}[uid]
			response = map[string]any{"code": 0, "data": map[string]any{"access_token": tok, "user": map[string]int{"id": uid}}}
		case "/api/v1/auth/me":
			if uid == 12 && offline.Load() {
				w.WriteHeader(503)
				return
			}
			response = map[string]any{"code": 0, "data": map[string]int{"id": uid, "balance": uid}}
		case "/api/v1/keys":
			items := []map[string]any{{"id": 2, "user_id": uid, "key": "owned-A"}}
			if uid == 12 {
				items = []map[string]any{{"id": 5, "user_id": uid, "key": "owned-B"}, {"id": 6, "user_id": uid, "key": "owned-C"}}
				if overlapping.Load() {
					items = append(items, map[string]any{"id": 7, "user_id": uid, "key": "owned-A"})
				}
			}
			response = map[string]any{"code": 0, "data": map[string]any{"pages": 1, "items": items}}
		case "/api/v1/usage/stats":
			usd, ok := map[string]float64{"2": 2, "5": 5, "6": 6, "7": 2}[r.URL.Query().Get("api_key_id")]
			assert.True(t, ok)
			response = map[string]any{"code": 0, "data": map[string]float64{"total_actual_cost": usd}}
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
			w.WriteHeader(404)
			return
		}
		data, err := common.Marshal(response)
		if assert.NoError(t, err) {
			_, _ = w.Write(data)
		}
	}))
	defer panel.Close()
	oldHTTP := httpClient
	httpClient = panel.Client()
	defer func() { httpClient = oldHTTP }()
	a := model.UpstreamBillingAccount{Id: "A", Name: "A", Kind: model.UpstreamBillingSub2API, PanelURL: panel.URL, UsdRate: 2, ChannelIds: []int{1, 2}}
	b := model.UpstreamBillingAccount{Id: "B", Name: "B", Kind: model.UpstreamBillingSub2API, PanelURL: panel.URL, UsdRate: 0.5, ChannelIds: []int{1}}
	ctx := context.Background()
	r := UpstreamCostRanges{TodayStart: 172800, YesterdayStart: 86400, WeekStart: 0, Now: 216000, Timezone: "UTC"}
	channels := []*model.Channel{{Id: 1, Key: "owned-A\nowned-B\nowned-C"}, {Id: 2, Key: "owned-A"}}
	require.NoError(t, SetSharedBillingPassword(&a, "userA", "fixture"))
	require.NoError(t, SetSharedBillingPassword(&b, "userB", "fixture"))
	require.NoError(t, CheckSharedBillingAccount(ctx, &a, channels), "can link first account before every channel key is covered")
	require.NoError(t, CheckSharedBillingAccount(ctx, &b, channels[:1]))
	unrelated := b
	assert.ErrorIs(t, CheckSharedBillingAccount(ctx, &unrelated, channels[1:]), errUncoveredBillingKey)
	run := func(accts ...model.UpstreamBillingAccount) (map[int]UpstreamCostResult, []UpstreamAccountForecast) {
		return QuerySharedBillingCosts(ctx, accts, channels, r, true)
	}
	partial, _ := run(a)
	assert.ErrorIs(t, partial[1].Err, errUncoveredBillingKey)
	assert.NoError(t, partial[2].Err)
	total, cards := run(a, b)
	require.NoError(t, total[1].Err)
	require.NoError(t, total[2].Err)
	assert.Equal(t, 12., total[1].Cost.Today)
	assert.Equal(t, 7.5, total[1].SharedSiteCost.Today)
	assert.Equal(t, 1., total[2].Cost.Today)
	assert.Equal(t, 2., total[2].SharedSiteCost.Today)
	require.Len(t, cards, 2)
	balances := map[string]float64{}
	for _, f := range cards {
		balances[f.AccountName] = f.Balance
	}
	assert.Equal(t, map[string]float64{"A": 11, "B": 12}, balances)
	overlapping.Store(true)
	ambiguous, _ := run(a, b)
	assert.ErrorIs(t, ambiguous[1].Err, errAmbiguousBillingKey)
	assert.Zero(t, ambiguous[1].Cost.Today)
	assert.NoError(t, ambiguous[2].Err)
	overlapping.Store(false)
	offline.Store(true)
	failed, cards := run(a, b)
	assert.Error(t, failed[1].Err)
	assert.NoError(t, failed[2].Err)
	require.Len(t, cards, 1)
	assert.Equal(t, "A", cards[0].AccountName)
}
