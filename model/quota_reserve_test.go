package model

import (
	"context"
	"io"
	"math"
	"sync"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/go-redis/redis/v8"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// Warm the same complete profile and balance that a request would read.
func populateUserCache(user User) error {
	_, err := GetUserCache(user.Id)
	return err
}

func createReserveTestUser(t *testing.T, quota int) User {
	t.Helper()
	user := User{
		Username:    "reserve-user-" + common.GetRandomString(6),
		Password:    "unused-password-hash",
		Role:        common.RoleCommonUser,
		Status:      common.UserStatusEnabled,
		Group:       "default",
		AuthVersion: 1,
		Quota:       quota,
		AffCode:     "reserve-aff-" + common.GetRandomString(8),
	}
	require.NoError(t, DB.Create(&user).Error)
	return user
}

func createReserveTestToken(t *testing.T, remainQuota int) Token {
	t.Helper()
	token := Token{
		UserId:      1,
		Key:         "reserve-token-" + common.GetRandomString(8),
		Name:        "reserve-test",
		Status:      common.TokenStatusEnabled,
		ExpiredTime: -1,
		RemainQuota: remainQuota,
	}
	require.NoError(t, token.Insert())
	return token
}

func getUserQuotaFromDB(t *testing.T, id int) int {
	t.Helper()
	var user User
	require.NoError(t, DB.Select("quota").First(&user, id).Error)
	return user.Quota
}

func getTokenFromDB(t *testing.T, id int) Token {
	t.Helper()
	var token Token
	require.NoError(t, DB.First(&token, id).Error)
	return token
}

func resetBatchUpdateTestState(t *testing.T) {
	t.Helper()
	oldBatchEnabled := common.BatchUpdateEnabled
	common.BatchUpdateEnabled = false
	for i := range BatchUpdateTypeCount {
		batchUpdateLocks[i].Lock()
		batchUpdateStores[i] = make(map[int]int)
		batchUpdateLocks[i].Unlock()
	}
	t.Cleanup(func() {
		common.BatchUpdateEnabled = oldBatchEnabled
		for i := range BatchUpdateTypeCount {
			batchUpdateLocks[i].Lock()
			batchUpdateStores[i] = make(map[int]int)
			batchUpdateLocks[i].Unlock()
		}
	})
}

func TestTryReserveQuotaWithoutRedis(t *testing.T) {
	truncateTables(t)
	resetBatchUpdateTestState(t)

	user := createReserveTestUser(t, 100)
	reserved, err := TryReserveUserQuota(user.Id, 60)
	require.NoError(t, err)
	assert.True(t, reserved)
	assert.Equal(t, 40, getUserQuotaFromDB(t, user.Id))

	reserved, err = TryReserveUserQuota(user.Id, 41)
	require.NoError(t, err)
	assert.False(t, reserved)
	assert.Equal(t, 40, getUserQuotaFromDB(t, user.Id))

	token := createReserveTestToken(t, 80)
	reserved, err = TryReserveTokenQuota(token.Id, token.Key, 25, false)
	require.NoError(t, err)
	assert.True(t, reserved)
	reloaded := getTokenFromDB(t, token.Id)
	assert.Equal(t, 55, reloaded.RemainQuota)
	assert.Equal(t, 25, reloaded.UsedQuota)

	reserved, err = TryReserveTokenQuota(token.Id, token.Key, 56, false)
	require.NoError(t, err)
	assert.False(t, reserved)
	assert.Equal(t, 55, getTokenFromDB(t, token.Id).RemainQuota)
}

func TestWalletReservationAdjustmentIsVisibleToTheNextReservation(t *testing.T) {
	for _, tc := range []struct {
		name  string
		redis bool
		batch bool
	}{{"database with batch enabled", false, true}, {"Redis direct", true, false}, {"Redis with batch enabled", true, true}} {
		t.Run(tc.name, func(t *testing.T) {
			truncateTables(t)
			resetBatchUpdateTestState(t)
			if tc.redis {
				useUserCacheMiniRedis(t)
			}
			common.BatchUpdateEnabled = tc.batch
			user := createReserveTestUser(t, 100)

			ok, err := TryReserveUserQuota(user.Id, 100)
			require.NoError(t, err)
			require.True(t, ok)
			require.NoError(t, AdjustReservedWalletQuota(user.Id, 75))
			assert.Equal(t, 75, getUserQuotaFromDB(t, user.Id))
			ok, err = TryReserveUserQuota(user.Id, 70)
			require.NoError(t, err)
			require.True(t, ok, "the released balance is available immediately")
			require.NoError(t, AdjustReservedWalletQuota(user.Id, -5))
			ok, err = TryReserveUserQuota(user.Id, 1)
			require.NoError(t, err)
			assert.False(t, ok, "the settlement debit is already reflected at admission")
			batchUpdate()
			assert.Zero(t, getUserQuotaFromDB(t, user.Id))
			// A concurrent top-up may already have filled the wallet.
			full := createReserveTestUser(t, common.MaxWalletQuota)
			require.ErrorIs(t, AdjustReservedWalletQuota(full.Id, 1), ErrWalletQuotaLimitExceeded)
			balance, err := GetUserQuota(full.Id, false)
			require.NoError(t, err)
			assert.Equal(t, common.MaxWalletQuota, balance)
		})
	}
}

// Redis applied the cache change but the caller could not read its reply.
type lostWalletSettlementReply struct{}

func (lostWalletSettlementReply) BeforeProcess(ctx context.Context, _ redis.Cmder) (context.Context, error) {
	return ctx, nil
}
func (lostWalletSettlementReply) AfterProcess(_ context.Context, cmd redis.Cmder) error {
	if cmd.Name() == "eval" {
		return io.ErrUnexpectedEOF
	}
	return nil
}
func (lostWalletSettlementReply) BeforeProcessPipeline(ctx context.Context, _ []redis.Cmder) (context.Context, error) {
	return ctx, nil
}
func (lostWalletSettlementReply) AfterProcessPipeline(context.Context, []redis.Cmder) error {
	return io.ErrUnexpectedEOF
}

func TestWalletSettlementDoesNotCreditTwiceAfterLostRedisReply(t *testing.T) {
	truncateTables(t)
	resetBatchUpdateTestState(t)
	useUserCacheMiniRedis(t)
	user := createReserveTestUser(t, 100)
	require.NoError(t, populateUserCache(user))
	common.RDB.AddHook(lostWalletSettlementReply{})
	require.NoError(t, AdjustReservedWalletQuota(user.Id, 50))
	balance, err := GetUserQuota(user.Id, false)
	require.NoError(t, err)
	assert.Equal(t, 150, balance)
	assert.Equal(t, 150, getUserQuotaFromDB(t, user.Id))
}

func TestWalletSettlementAfterCacheEvictionDoesNotReleaseTheHoldTwice(t *testing.T) {
	truncateTables(t)
	resetBatchUpdateTestState(t)
	useUserCacheMiniRedis(t)
	common.BatchUpdateEnabled = true
	user := createReserveTestUser(t, 100)
	require.NoError(t, populateUserCache(user))

	ok, err := TryReserveUserQuota(user.Id, 100)
	require.NoError(t, err)
	require.True(t, ok)
	require.NoError(t, invalidateUserCache(user.Id))
	require.NoError(t, AdjustReservedWalletQuota(user.Id, 75))
	batchUpdate()
	cached, err := GetUserCache(user.Id)
	require.NoError(t, err)
	assert.Equal(t, 75, getUserQuotaFromDB(t, user.Id))
	assert.Equal(t, 75, cached.Quota)
	ok, err = TryReserveUserQuota(user.Id, 100)
	require.NoError(t, err)
	assert.False(t, ok)
}

func TestWalletCommitPreservesProfileAndRejectsLateBalanceFill(t *testing.T) {
	for _, state := range []string{"cold", "warm"} {
		t.Run(state, func(t *testing.T) {
			truncateTables(t)
			resetBatchUpdateTestState(t)
			useUserCacheMiniRedis(t)
			user := createReserveTestUser(t, 100)
			if state == "warm" {
				require.NoError(t, populateUserCache(user))
			}
			ok, err := TryReserveUserQuota(user.Id, 100)
			require.NoError(t, err)
			require.True(t, ok)
			if state == "warm" {
				profile, err := cacheGetUserBase(user.Id)
				require.NoError(t, err, "a hold should not evict the whole profile")
				assert.Equal(t, user.Username, profile.Username)
				assert.Equal(t, user.Group, profile.Group)
			}

			// A release commits between reading the database and caching the result.
			const callback = "test:release_after_wallet_read"
			released := false
			require.NoError(t, DB.Callback().Query().After("gorm:query").Register(callback, func(tx *gorm.DB) {
				if tx.Statement.Table == "users" && !released {
					released = true
					require.NoError(t, AdjustReservedWalletQuota(user.Id, 75))
				}
			}))
			t.Cleanup(func() { assert.NoError(t, DB.Callback().Query().Remove(callback)) })
			_, err = GetUserQuota(user.Id, false)
			require.NoError(t, err)
			require.True(t, released)
			balance, err := GetUserQuota(user.Id, false)
			require.NoError(t, err)
			assert.Equal(t, 75, balance)
		})
	}
}

func TestConcurrentWalletReservationsRespectCommittedBalance(t *testing.T) {
	truncateTables(t)
	resetBatchUpdateTestState(t)
	useUserCacheMiniRedis(t)
	common.BatchUpdateEnabled = true
	user := createReserveTestUser(t, 400)
	require.NoError(t, populateUserCache(user))
	// Another node has charged 100 and Redis still shows 400.
	require.NoError(t, DB.Model(&user).Update("quota", 300).Error)

	var admitted [4]bool
	var errs [4]error
	start := make(chan struct{})
	var wg sync.WaitGroup
	for i := range admitted {
		wg.Go(func() {
			<-start
			admitted[i], errs[i] = TryReserveUserQuota(user.Id, 100)
		})
	}
	close(start)
	wg.Wait()
	for _, err := range errs {
		require.NoError(t, err)
	}
	require.ElementsMatch(t, []bool{true, true, true, false}, admitted[:])
	assert.Zero(t, getUserQuotaFromDB(t, user.Id))

	// One failure, one call costing 25, and one costing 115.
	for _, delta := range []int{100, 75, -15} {
		require.NoError(t, AdjustReservedWalletQuota(user.Id, delta))
	}
	batchUpdate()
	assert.Equal(t, 160, getUserQuotaFromDB(t, user.Id))
	balance, err := GetUserQuota(user.Id, false)
	require.NoError(t, err)
	assert.Equal(t, 160, balance)
}

func TestRedisBatchReservesWalletImmediatelyAndQueuesTokenUsage(t *testing.T) {
	truncateTables(t)
	resetBatchUpdateTestState(t)
	useUserCacheMiniRedis(t)
	common.BatchUpdateEnabled = true

	user := createReserveTestUser(t, 10)
	reserved, err := TryReserveUserQuota(user.Id, 8)
	require.NoError(t, err)
	assert.True(t, reserved)
	assert.Equal(t, 2, getUserQuotaFromDB(t, user.Id))

	reserved, err = TryReserveUserQuota(user.Id, 3)
	require.NoError(t, err)
	assert.False(t, reserved, "the first hold must block a second spend")
	cachedUser, err := GetUserCache(user.Id)
	require.NoError(t, err)
	assert.Equal(t, 2, cachedUser.Quota)

	token := createReserveTestToken(t, 9)
	reserved, err = TryReserveTokenQuota(token.Id, token.Key, 7, false)
	require.NoError(t, err)
	assert.True(t, reserved)
	reserved, err = TryReserveTokenQuota(token.Id, token.Key, 3, false)
	require.NoError(t, err)
	assert.False(t, reserved)
	assert.Equal(t, 9, getTokenFromDB(t, token.Id).RemainQuota)

	batchUpdate()
	assert.Equal(t, 2, getUserQuotaFromDB(t, user.Id))
	reloadedToken := getTokenFromDB(t, token.Id)
	assert.Equal(t, 2, reloadedToken.RemainQuota)
	assert.Equal(t, 7, reloadedToken.UsedQuota)
}

func TestWalletChargesAreImmediateWhileUsageRemainsBatched(t *testing.T) {
	truncateTables(t)
	resetBatchUpdateTestState(t)
	common.BatchUpdateEnabled = true

	user := createReserveTestUser(t, common.MaxQuota*2+100)
	for range 2 {
		require.NoError(t, DecreaseUserQuota(user.Id, common.MaxQuota, false))
		UpdateUserUsedQuotaAndRequestCount(user.Id, common.MaxQuota)
	}
	assert.Equal(t, 100, getUserQuotaFromDB(t, user.Id))
	require.NoError(t, IncreaseUserQuota(user.Id, 25, false))
	var before, after User
	require.NoError(t, DB.First(&before, user.Id).Error)
	assert.Equal(t, 125, before.Quota)
	assert.Zero(t, before.UsedQuota)
	assert.Zero(t, before.RequestCount)

	batchUpdate()
	require.NoError(t, DB.First(&after, user.Id).Error)
	assert.Equal(t, 125, after.Quota)
	assert.Equal(t, common.MaxQuota*2, after.UsedQuota)
	assert.Equal(t, 2, after.RequestCount)
}

func TestBatchUpdateAccumulatorSaturatesOverflow(t *testing.T) {
	resetBatchUpdateTestState(t)

	addNewRecord(BatchUpdateTypeUsedQuota, 1, math.MaxInt)
	addNewRecord(BatchUpdateTypeUsedQuota, 1, 1)
	batchUpdateLocks[BatchUpdateTypeUsedQuota].Lock()
	assert.Equal(t, math.MaxInt, batchUpdateStores[BatchUpdateTypeUsedQuota][1])
	batchUpdateLocks[BatchUpdateTypeUsedQuota].Unlock()

	batchUpdateLocks[BatchUpdateTypeUsedQuota].Lock()
	batchUpdateStores[BatchUpdateTypeUsedQuota] = make(map[int]int)
	batchUpdateLocks[BatchUpdateTypeUsedQuota].Unlock()
	addNewRecord(BatchUpdateTypeUsedQuota, 1, math.MinInt)
	addNewRecord(BatchUpdateTypeUsedQuota, 1, -1)
	batchUpdateLocks[BatchUpdateTypeUsedQuota].Lock()
	assert.Equal(t, math.MinInt, batchUpdateStores[BatchUpdateTypeUsedQuota][1])
	batchUpdateLocks[BatchUpdateTypeUsedQuota].Unlock()
}

func TestReserveFallsBackToDatabaseWhenRedisIsUnavailable(t *testing.T) {
	truncateTables(t)
	resetBatchUpdateTestState(t)
	server := useUserCacheMiniRedis(t)

	user := createReserveTestUser(t, 20)
	require.NoError(t, populateUserCache(user))
	server.Close()

	// Redis 故障时降级为数据库条件更新：服务保持可用且不会超扣。
	reserved, err := TryReserveUserQuota(user.Id, 5)
	require.NoError(t, err)
	assert.True(t, reserved)
	assert.Equal(t, 15, getUserQuotaFromDB(t, user.Id))

	reserved, err = TryReserveUserQuota(user.Id, 16)
	require.NoError(t, err)
	assert.False(t, reserved)
	assert.Equal(t, 15, getUserQuotaFromDB(t, user.Id))
}

func TestSynchronousReserveCompensatesCacheWhenPersistenceFails(t *testing.T) {
	truncateTables(t)
	resetBatchUpdateTestState(t)
	useUserCacheMiniRedis(t)

	user := createReserveTestUser(t, 10)
	require.NoError(t, populateUserCache(user))
	require.NoError(t, DB.Delete(&user).Error)

	reserved, err := TryReserveUserQuota(user.Id, 6)
	assert.False(t, reserved)
	assert.ErrorIs(t, err, gorm.ErrRecordNotFound)
	cached, cacheErr := cacheGetUserBase(user.Id)
	require.NoError(t, cacheErr)
	assert.Equal(t, 10, cached.Quota)

	token := createReserveTestToken(t, 12)
	_, err = GetTokenByKey(token.Key, true)
	require.NoError(t, err)
	require.NoError(t, DB.Delete(&token).Error)
	reserved, err = TryReserveTokenQuota(token.Id, token.Key, 7, false)
	assert.False(t, reserved)
	assert.ErrorIs(t, err, gorm.ErrRecordNotFound)
	cachedToken, cacheErr := cacheGetTokenByKey(token.Key)
	require.NoError(t, cacheErr)
	assert.Equal(t, 12, cachedToken.RemainQuota)
	assert.Zero(t, cachedToken.UsedQuota)
}

func TestTokenCacheInitPreservesLiveQuotaAndFenceBlocksStaleSnapshot(t *testing.T) {
	truncateTables(t)
	resetBatchUpdateTestState(t)
	server := useUserCacheMiniRedis(t)

	token := createReserveTestToken(t, 100)
	loaded, err := GetTokenByKey(token.Key, true)
	require.NoError(t, err)
	stale := *loaded

	result, err := cacheApplyTokenQuotaDelta(token.Id, token.Key, -70)
	require.NoError(t, err)
	require.Equal(t, cacheQuotaOK, result)

	// 已存在的哈希只刷新 TTL：数据库快照不得覆盖已被原子预扣的余额。
	code, err := cacheInitToken(stale)
	require.NoError(t, err)
	assert.Equal(t, 2, code)
	cached, err := cacheGetTokenByKey(token.Key)
	require.NoError(t, err)
	assert.Equal(t, 30, cached.RemainQuota)

	// 变更期间：fence 删除缓存并拦截并发读者手中的过期快照。
	require.NoError(t, invalidateTokenCacheForMutation(token.Key))
	code, err = cacheInitToken(stale)
	require.NoError(t, err)
	assert.Zero(t, code, "the pre-mutation snapshot must not be published while fenced")
	_, err = cacheGetTokenByKey(token.Key)
	assert.Error(t, err)

	// fence 过期后可重新从数据库水合。
	server.FastForward(time.Duration(tokenCacheFenceSeconds+1) * time.Second)
	fresh, err := GetTokenByKey(token.Key, false)
	require.NoError(t, err)
	assert.Equal(t, 100, fresh.RemainQuota)
	cached, err = cacheGetTokenByKey(token.Key)
	require.NoError(t, err)
	assert.Equal(t, 100, cached.RemainQuota)
}
