package model

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/QuantumNous/new-api/common"
	"gorm.io/gorm"
)

// A failed COMMIT may have reached the server. Replaying the delta could
// charge twice even though both writes were part of the same transaction.
var ErrSettlementCommitUnknown = errors.New("quota settlement commit outcome unknown")

// SettlementToken identifies the token charged alongside the funding source.
// Playground requests have no token.
type SettlementToken struct {
	ID  int
	Key string
	// The token did not reserve this part of the wallet hold.
	WalletReservationExcess int
}

// QuotaGeneration belongs to the live counters, not to a request. Concurrent
// settlements share it. Expiry and rehydration from SQL start a new generation.
// HSETNX never runs on a missing hash, and metadata refreshes leave it intact.
const quotaGenerationScript = `
if redis.call('HEXISTS', KEYS[1], ARGV[1]) == 0 then
  return ''
end
redis.call('HSETNX', KEYS[1], 'QuotaGeneration', ARGV[2])
return redis.call('HGET', KEYS[1], 'QuotaGeneration')`

const matchQuotaGeneration = `
if redis.call('HGET', KEYS[1], 'QuotaGeneration') ~= ARGV[4] then
  return -1
end
`

// A token can have outstanding batch changes. Apply a settlement only to
// the live counter we saw before commit, never to a later SQL refill.
func settlementTokenGeneration(token *SettlementToken) string {
	if !common.RedisEnabled || token == nil {
		return ""
	}
	ctx, cancel := context.WithTimeout(context.Background(), 250*time.Millisecond)
	defer cancel()
	generation, err := common.RDB.Eval(ctx, quotaGenerationScript, []string{getTokenCacheKey(token.Key)}, "RemainQuota", common.GetUUID()).Text()
	if err != nil {
		common.SysError(common.LogText("failed to identify quota cache generations: %s", err))
		return ""
	}
	return generation
}

// A failed callback never attempted COMMIT. Once it has succeeded, the
// transaction error alone cannot tell us whether COMMIT took effect.
func settlementTransaction(apply func(*gorm.DB) error) error {
	readyToCommit := false
	err := DB.Transaction(func(tx *gorm.DB) error {
		err := apply(tx)
		readyToCommit = err == nil
		return err
	})
	if err != nil && readyToCommit {
		return fmt.Errorf("%w: %w", ErrSettlementCommitUnknown, err)
	}
	return err
}

// SettleWalletQuota charges the full difference, including wallet arrears.
func SettleWalletQuota(userID, delta int, token *SettlementToken) error {
	if delta == 0 && (token == nil || token.WalletReservationExcess == 0) {
		return nil
	}
	if delta < -common.MaxWalletQuota || delta > common.MaxWalletQuota {
		return ErrWalletQuotaLimitExceeded
	}
	return settleQuota(int64(delta), token, userID, nil)
}

// settleQuota applies the funding adjustment (a wallet or a subscription)
// and the token adjustment together. A positive delta is a charge.
func settleQuota(delta int64, token *SettlementToken, walletID int, subscription func(*gorm.DB) error) error {
	tokenDelta := delta
	if token != nil {
		excess := int64(token.WalletReservationExcess)
		if token.ID <= 0 || excess < 0 || excess > common.MaxQuota || delta < -common.MaxQuota || delta > common.MaxQuota-excess {
			return errors.New("invalid token settlement")
		}
		tokenDelta += excess
		if tokenDelta == 0 {
			token = nil
		}
	}
	if subscription == nil && walletID <= 0 {
		return errors.New("invalid wallet settlement")
	}
	// Wallet holds and settlement deltas must be visible to the next
	// concurrent request even when usage counters are written in batches.
	var tokenGeneration string
	// Never send a paired adjustment to two independent batch queues.
	for attempt := range 2 {
		tokenWriteFailed := false
		err := settlementTransaction(func(tx *gorm.DB) error {
			var err error
			if subscription != nil {
				err = subscription(tx)
			} else if delta != 0 {
				err = applyWalletDelta(tx, walletID, -int(delta))
			}
			if err != nil {
				return err
			}
			if token != nil {
				// Soft deletion during an in-flight request must not cancel
				// its charge. This update leaves the deletion marker intact.
				if err := applyTokenQuotaDelta(tx.Unscoped(), token.ID, -int(tokenDelta)); err != nil {
					tokenWriteFailed = true
					return err
				}
			}
			tokenGeneration = settlementTokenGeneration(token)
			return nil
		})
		if walletID > 0 && delta != 0 && (err == nil || errors.Is(err, ErrSettlementCommitUnknown)) {
			invalidateWalletSnapshot(walletID)
		}
		if err == nil {
			break
		}
		// The relay normally calls Settle just once. Retry a failed token
		// write once, only when COMMIT was never attempted.
		if tokenWriteFailed && attempt == 0 && !errors.Is(err, gorm.ErrRecordNotFound) {
			time.Sleep(50 * time.Millisecond)
			continue
		}
		return err
	}

	// Apply a delta only to the same live counters. Never replace a balance
	// that may include reservations from other requests or other instances.
	ctx := context.Background()
	if tokenGeneration != "" {
		if err := common.RDB.Eval(ctx, matchQuotaGeneration+tokenQuotaDeltaScript,
			[]string{getTokenCacheKey(token.Key)}, -tokenDelta, token.ID, common.GetTimestamp(), tokenGeneration).Err(); err != nil {
			common.SysError(common.LogText("failed to sync settlement for token %d: %s", token.ID, err))
		}
	}
	return nil
}
