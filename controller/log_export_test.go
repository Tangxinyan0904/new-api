package controller

import (
	"archive/zip"
	"bytes"
	"context"
	"database/sql"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting/operation_setting"

	"github.com/alicebob/miniredis/v2"
	"github.com/gin-gonic/gin"
	"github.com/go-redis/redis/v8"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// callLogHandler runs a log handler as the given user and returns the JSON
// lines of the response.
func callLogHandler(t *testing.T, handler gin.HandlerFunc, userId int, role int, query string) []map[string]any {
	t.Helper()
	recorder := httptest.NewRecorder()
	ctx, _ := gin.CreateTestContext(recorder)
	ctx.Request = httptest.NewRequest(http.MethodGet, "/api/log?"+query, nil)
	ctx.Set("id", userId)
	ctx.Set("role", role)
	handler(ctx)
	var lines []map[string]any
	for line := range strings.SplitSeq(strings.TrimSpace(recorder.Body.String()), "\n") {
		var value map[string]any
		require.NoError(t, common.UnmarshalJsonStr(line, &value))
		lines = append(lines, value)
	}
	return lines
}

func exportedRequestIds(lines []map[string]any) []any {
	ids := make([]any, 0, len(lines))
	for _, line := range lines[:len(lines)-1] {
		ids = append(ids, line["request_id"])
	}
	return ids
}

// seedExportLogs stores logs of two users: three in the last hour and one
// from 400 days ago.
func seedExportLogs(t *testing.T, mainDB *gorm.DB, logDB *gorm.DB, now int64) {
	t.Helper()
	require.NoError(t, mainDB.Create(&model.Channel{Id: 9, Name: "primary"}).Error)
	logs := []model.Log{
		{UserId: 1, Username: "alice", CreatedAt: now - 3600, Type: model.LogTypeConsume, ModelName: "gpt-a", ChannelId: 9, Quota: 10, RequestId: "a-1", Other: `{"admin_info":{"use_channel":["9"]}}`},
		{UserId: 2, Username: "bob", CreatedAt: now - 1800, Type: model.LogTypeConsume, ModelName: "gpt-b", ChannelId: 9, Quota: 20, RequestId: "b-1"},
		{UserId: 1, Username: "alice", CreatedAt: now - 60, Type: model.LogTypeError, ModelName: "gpt-a", RequestId: "a-2"},
		{UserId: 1, Username: "alice", CreatedAt: now - 400*24*3600, Type: model.LogTypeConsume, ModelName: "gpt-a", RequestId: "a-old"},
	}
	for i := range logs {
		require.NoError(t, logDB.Create(&logs[i]).Error)
	}
}

func useLogExportDatabases(t *testing.T, mainDB *gorm.DB, logDB *gorm.DB, mainType common.DatabaseType, logType common.DatabaseType) {
	t.Helper()
	previousDB, previousLogDB := model.DB, model.LOG_DB
	previousMain, previousLog := common.MainDatabaseType(), common.LogDatabaseType()
	previousRedis, previousMemory := common.RedisEnabled, common.MemoryCacheEnabled
	model.DB, model.LOG_DB = mainDB, logDB
	common.SetDatabaseTypes(mainType, logType)
	common.RedisEnabled, common.MemoryCacheEnabled = false, false
	t.Cleanup(func() {
		model.DB, model.LOG_DB = previousDB, previousLogDB
		common.SetDatabaseTypes(previousMain, previousLog)
		common.RedisEnabled, common.MemoryCacheEnabled = previousRedis, previousMemory
	})
}

func forEachLogDatabase(t *testing.T, verify func(*testing.T, *gorm.DB)) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	previousMaster := common.IsMasterNode
	common.IsMasterNode = true
	t.Cleanup(func() { common.IsMasterNode = previousMaster })
	for _, tc := range []struct {
		kind, env string
		typ       common.DatabaseType
	}{
		{"sqlite", "", common.DatabaseTypeSQLite},
		{"mysql", "AUDIT_MYSQL_DSN", common.DatabaseTypeMySQL},
		{"postgres", "AUDIT_POSTGRES_DSN", common.DatabaseTypePostgreSQL},
		{"clickhouse", "AUDIT_CLICKHOUSE_DSN", common.DatabaseTypeClickHouse},
	} {
		t.Run(tc.kind, func(t *testing.T) {
			dsn := os.Getenv(tc.env)
			if tc.env != "" && dsn == "" {
				t.Skip(tc.env + " is not configured")
			}
			db, isolatedDSN := newAuditTestDatabase(t, tc.kind, dsn)
			mainType := tc.typ
			mainKind, mainDSN := tc.kind, dsn
			if tc.kind == "clickhouse" {
				mainKind, mainDSN, mainType = "sqlite", "", common.DatabaseTypeSQLite
			}
			mainDB, _ := newAuditTestDatabase(t, mainKind, mainDSN)
			useLogExportDatabases(t, mainDB, db, mainType, tc.typ)
			require.NoError(t, mainDB.AutoMigrate(&model.Channel{}))
			if tc.kind == "sqlite" {
				previousPath := common.SQLitePath
				t.Cleanup(func() { common.SQLitePath = previousPath })
				common.SQLitePath, isolatedDSN = isolatedDSN, "local"
			}
			t.Setenv("LOG_SQL_DSN", isolatedDSN)
			require.NoError(t, model.InitLogDB())
			pool, err := model.LOG_DB.DB()
			require.NoError(t, err)
			t.Cleanup(func() { _ = pool.Close() })
			versionSQL := "SELECT version()"
			if tc.kind == "sqlite" {
				versionSQL = "SELECT sqlite_version()"
			}
			var version string
			require.NoError(t, model.LOG_DB.Raw(versionSQL).Scan(&version).Error)
			t.Logf("log database: %s %s", tc.kind, version)
			verify(t, mainDB)
		})
	}
}

func TestLogExportDatabaseMatrix(t *testing.T) {
	forEachLogDatabase(t, func(t *testing.T, mainDB *gorm.DB) {
		now := time.Now().Unix()
		seedExportLogs(t, mainDB, model.LOG_DB, now)
		query := fmt.Sprintf("start_timestamp=%d&end_timestamp=%d", now-2*24*3600, now+3600)

		listed := callLogHandler(t, GetUserLogs, 1, common.RoleCommonUser, query)[0]
		require.Equal(t, true, listed["success"])
		assert.EqualValues(t, 2, listed["data"].(map[string]any)["total"])
		listed = callLogHandler(t, GetAllLogs, 3, common.RoleAdminUser, query+"&username=alice")[0]
		require.Equal(t, true, listed["success"])
		assert.EqualValues(t, 2, listed["data"].(map[string]any)["total"])

		own := callLogHandler(t, ExportUserLogs, 1, common.RoleCommonUser, query)
		require.Len(t, own, 3)
		assert.Equal(t, []any{"a-2", "a-1"}, exportedRequestIds(own))
		assert.Equal(t, map[string]any{"success": true, "message": "", "data": map[string]any{"count": float64(2)}}, own[2])
		assert.Equal(t, float64(1), own[0]["id"], "user exports carry list positions, not row ids")
		assert.Empty(t, own[1]["channel_name"])
		assert.NotContains(t, own[1]["other"], "admin_info")

		all := callLogHandler(t, ExportAllLogs, 3, common.RoleAdminUser, query+"&model_name=gpt-%25")
		require.Len(t, all, 4)
		assert.Equal(t, []any{"a-2", "b-1", "a-1"}, exportedRequestIds(all))
		assert.Equal(t, "primary", all[2]["channel_name"])
		assert.Contains(t, all[2]["other"], "admin_info")
		assert.Equal(t, true, all[3]["success"])

		t.Run("usage statistics", verifyLogStatsUserScope)
		t.Run("database outage", func(t *testing.T) {
			verifyDatabaseOutageResponses(t, query)
		})
	})
}

func TestUsageLogRequestIPVisibility(t *testing.T) {
	prevConsume, prevExport := common.LogConsumeEnabled, common.DataExportEnabled
	common.LogConsumeEnabled, common.DataExportEnabled = true, false
	t.Cleanup(func() { common.LogConsumeEnabled, common.DataExportEnabled = prevConsume, prevExport })
	forEachLogDatabase(t, func(t *testing.T, mainDB *gorm.DB) {
		require.NoError(t, mainDB.AutoMigrate(&model.User{}))
		member := model.User{Username: "ip-member", AffCode: "iplogtest", Role: common.RoleCommonUser, Status: common.UserStatusEnabled}
		require.NoError(t, mainDB.Create(&member).Error)
		const tokenID = 11
		const expectedIP = "2001:db8::20"
		engine := gin.New()
		require.NoError(t, engine.SetTrustedProxies([]string{"192.0.2.1"}))
		for _, step := range []struct {
			userSetting, id string
		}{
			{`{}`, "private"},
			{`{"record_ip_log":true}`, "visible"},
		} {
			require.NoError(t, mainDB.Model(&member).UpdateColumn("setting", step.userSetting).Error)
			c := gin.CreateTestContextOnly(httptest.NewRecorder(), engine)
			c.Request = httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
			c.Request.RemoteAddr = "192.0.2.1:443"
			c.Request.Header.Set("X-Forwarded-For", expectedIP)
			c.Set("username", member.Username)
			c.Set(common.RequestIdKey, step.id+"-consume")
			other := model.NewLogOther()
			other.SetPublic("request_path", c.Request.URL.Path)
			model.RecordConsumeLog(c, member.Id, model.RecordConsumeLogParams{TokenId: tokenID, Other: other})
			c.Set(common.RequestIdKey, step.id+"-error")
			model.RecordErrorLog(c, member.Id, 0, "", "", "failed", tokenID, 0, false, "", nil)
		}
		// Some internally initiated attempts have a context but no incoming request.
		internal := gin.CreateTestContextOnly(httptest.NewRecorder(), engine)
		internal.Set(common.RequestIdKey, "no-request")
		model.RecordConsumeLog(internal, member.Id, model.RecordConsumeLogParams{TokenId: tokenID})
		// Historical rows predate admin-only capture and can have an empty IP.
		require.NoError(t, model.LOG_DB.Create(&model.Log{UserId: member.Id, Type: model.LogTypeError, TokenId: tokenID, CreatedAt: time.Now().Unix(), RequestId: "historical"}).Error)

		for _, role := range []int{common.RoleCommonUser, common.RoleAdminUser, common.RoleRootUser} {
			list, export := GetAllLogs, ExportAllLogs
			viewerID := member.Id + 1
			if role == common.RoleCommonUser {
				viewerID = member.Id
				list, export = GetUserLogs, ExportUserLogs
			}
			records := callLogHandler(t, list, viewerID, role, "")[0]
			require.Equal(t, true, records["success"])
			items := records["data"].(map[string]any)["items"].([]any)
			exported := callLogHandler(t, export, viewerID, role, "")
			require.Len(t, items, 6)
			require.Len(t, exported, 7)
			require.Equal(t, true, exported[6]["success"])
			rows := exported[:6]
			for _, item := range items {
				rows = append(rows, item.(map[string]any))
			}
			for _, row := range rows {
				id := row["request_id"].(string)
				want := expectedIP
				if id == "no-request" || id == "historical" || (role == common.RoleCommonUser && strings.HasPrefix(id, "private-")) {
					want = ""
				}
				assert.Equal(t, want, row["ip"], "role %d, request %s", role, id)
				if role == common.RoleCommonUser {
					assert.NotContains(t, row["other"], expectedIP)
				}
			}
		}
		logs, err := model.GetLogByTokenId(tokenID)
		require.NoError(t, err)
		require.Len(t, logs, 6)
		for _, log := range logs {
			if strings.HasPrefix(log.RequestId, "visible-") {
				assert.Equal(t, expectedIP, log.Ip)
			} else {
				assert.Empty(t, log.Ip)
			}
			assert.NotContains(t, log.Other, expectedIP)
		}
	})
}

func verifyLogStatsUserScope(t *testing.T) {
	require.NoError(t, model.DB.AutoMigrate(&model.SystemInstance{}))
	t.Cleanup(service.BeginRelayRequest(41, 11))
	t.Cleanup(service.BeginRelayRequest(42, 12))
	require.NoError(t, model.DB.Create(&model.SystemInstance{NodeName: "review-peer", LastSeenAt: time.Now().Unix(), Info: `{"relay_activity":{"total":4,"users":{"41":2,"42":2}}}`}).Error)
	const username = "usage%"
	now := time.Now().Unix()
	logs := []model.Log{
		{UserId: 41, Username: "before-rename", Type: model.LogTypeConsume, CreatedAt: now - 300, Quota: 11},
		{UserId: 41, Username: username, Type: model.LogTypeConsume, CreatedAt: now, Quota: 2, PromptTokens: 3, CompletionTokens: 4},
		{UserId: 42, Username: "usage-team", Type: model.LogTypeConsume, CreatedAt: now - 300, Quota: 23},
		{UserId: 42, Username: "usage-team", Type: model.LogTypeConsume, CreatedAt: now, Quota: 5, PromptTokens: 8, CompletionTokens: 2},
	}
	require.NoError(t, model.LOG_DB.Create(&logs).Error)

	selfStat := func(c *gin.Context) {
		c.Set("username", username)
		GetLogsSelfStat(c)
	}
	historical := fmt.Sprintf("start_timestamp=%d&end_timestamp=%d", now-600, now-120)
	own := callLogHandler(t, selfStat, 41, common.RoleCommonUser, historical)[0]
	require.Equal(t, true, own["success"])
	assert.Equal(t, map[string]any{"quota": 11.0, "rpm": 1.0, "tpm": 7.0, "concurrency": 3.0}, own["data"])

	missingID := callLogHandler(t, selfStat, 0, common.RoleCommonUser, "")[0]
	assert.Equal(t, false, missingID["success"])

	admin := callLogHandler(t, GetLogsStat, 3, common.RoleAdminUser, "username=usage%25")[0]
	require.Equal(t, true, admin["success"])
	assert.Equal(t, map[string]any{"quota": 30.0, "rpm": 2.0, "tpm": 17.0, "concurrency": 6.0}, admin["data"])
}

// Return the same transport error a driver reports during an outage, including
// for the raw Rows path used by Scan. The other pool operations stay available.
type unavailableQueryPool struct {
	gorm.ConnPool
	cause error
}

func (p unavailableQueryPool) QueryContext(context.Context, string, ...any) (*sql.Rows, error) {
	return nil, p.cause
}

func verifyDatabaseOutageResponses(t *testing.T, query string) {
	t.Helper()
	mainDB, logDB := model.DB, model.LOG_DB
	t.Cleanup(func() { model.DB, model.LOG_DB = mainDB, logDB })
	outage := &net.OpError{Op: "dial", Net: "tcp", Addr: &net.TCPAddr{IP: net.IPv4(10, 23, 47, 81), Port: 5900}, Err: os.ErrDeadlineExceeded}
	unavailable := logDB.Session(&gorm.Session{Context: t.Context()})
	unavailable.Statement.ConnPool = unavailableQueryPool{unavailable.Statement.ConnPool, outage}

	const message = "Database error, please contact the administrator"
	want := map[string]any{"success": false, "message": message, "message_key": message}
	if !common.UsingLogDatabase(common.DatabaseTypeClickHouse) {
		model.DB = unavailable
		// The log query succeeds, then reading the channel names fails.
		assert.Equal(t, want, callLogHandler(t, GetAllLogs, 3, common.RoleAdminUser, query)[0])
		assert.Equal(t, want, callLogHandler(t, GetUserQuotaDates, 1, common.RoleCommonUser, query)[0])
		assert.Equal(t, want, callLogHandler(t, GetDashboardPerfMetricsSummary, 3, common.RoleAdminUser, query)[0])
	}
	model.DB, model.LOG_DB = mainDB, unavailable
	assert.Equal(t, want, callLogHandler(t, GetAllLogs, 3, common.RoleAdminUser, query)[0])
	invalid := callLogHandler(t, GetAllLogs, 3, common.RoleAdminUser, "model_name=%25%25")[0]
	assert.Equal(t, "The search pattern cannot contain consecutive % wildcards", invalid["message_key"])

	var count int
	err := unavailable.Raw("SELECT 1").Scan(&count).Error
	require.ErrorIs(t, err, outage)
	assert.EqualError(t, err, message)
}

func TestLogExportRules(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db, _ := newAuditTestDatabase(t, "sqlite", "")
	useLogExportDatabases(t, db, db, common.DatabaseTypeSQLite, common.DatabaseTypeSQLite)
	require.NoError(t, db.AutoMigrate(&model.Channel{}, &model.Log{}, &model.QuotaData{}))
	now := time.Now().Unix()
	seedExportLogs(t, db, db, now)
	logSetting := operation_setting.GetLogSetting()
	previousSetting := *logSetting
	t.Cleanup(func() { *logSetting = previousSetting })
	recent := fmt.Sprintf("start_timestamp=%d&end_timestamp=%d", now-2*24*3600, now)
	tooLong := fmt.Sprintf("start_timestamp=%d&end_timestamp=%d", now-366*24*3600, now)

	t.Run("time range", func(t *testing.T) {
		rejected := callLogHandler(t, ExportAllLogs, 3, common.RoleAdminUser, tooLong)
		require.Len(t, rejected, 1)
		assert.Equal(t, false, rejected[0]["success"])
		assert.Equal(t, "The time range cannot exceed {{days}} days", rejected[0]["message_key"])
		assert.Equal(t, map[string]any{"days": float64(365)}, rejected[0]["message_params"])

		assert.Equal(t, false, callLogHandler(t, GetUserLogs, 1, common.RoleCommonUser, tooLong)[0]["success"])
		assert.Equal(t, false, callLogHandler(t, GetLogsSelfStat, 1, common.RoleCommonUser, tooLong)[0]["success"])
		assert.Equal(t, true, callLogHandler(t, GetUserLogs, 3, common.RoleAdminUser, tooLong)[0]["success"], "administrators search their own logs without a limit")

		// The dashboard follows the same range instead of its old one-month limit.
		fortyDays := fmt.Sprintf("start_timestamp=%d&end_timestamp=%d", now-40*24*3600, now)
		for _, handler := range []gin.HandlerFunc{GetUserQuotaDates, GetUserFlowQuotaDates} {
			assert.Equal(t, "The time range cannot exceed {{days}} days", callLogHandler(t, handler, 1, common.RoleCommonUser, tooLong)[0]["message_key"])
			assert.Equal(t, true, callLogHandler(t, handler, 1, common.RoleCommonUser, fortyDays)[0]["success"])
		}

		// Without a start, a user's search reaches back the whole range.
		listed := callLogHandler(t, GetUserLogs, 1, common.RoleCommonUser, "")[0]
		assert.Equal(t, true, listed["success"])
		assert.EqualValues(t, 2, listed["data"].(map[string]any)["total"])

		logSetting.MaxRangeDays = 400
		assert.Equal(t, true, callLogHandler(t, GetUserLogs, 1, common.RoleCommonUser, tooLong)[0]["success"])
		logSetting.MaxRangeDays = previousSetting.MaxRangeDays
	})

	t.Run("user export switch", func(t *testing.T) {
		logSetting.UserExportEnabled = false
		t.Cleanup(func() { logSetting.UserExportEnabled = previousSetting.UserExportEnabled })
		disabled := callLogHandler(t, ExportUserLogs, 1, common.RoleCommonUser, recent)
		require.Len(t, disabled, 1)
		assert.Equal(t, "Log export is disabled", disabled[0]["message_key"])
		assert.Equal(t, true, callLogHandler(t, ExportUserLogs, 3, common.RoleAdminUser, recent)[0]["success"], "administrators export their own logs even when users cannot")
	})

	t.Run("one export per user", func(t *testing.T) {
		release, ok, err := service.AcquireLogExportLock(1)
		require.NoError(t, err)
		require.True(t, ok)
		busy := callLogHandler(t, ExportUserLogs, 1, common.RoleCommonUser, recent)
		require.Len(t, busy, 1)
		assert.Equal(t, "Another log export is running. Try again after it finishes.", busy[0]["message_key"])
		other := callLogHandler(t, ExportUserLogs, 2, common.RoleCommonUser, recent)
		assert.Equal(t, true, other[len(other)-1]["success"], "other users are not blocked")
		release()
		assert.Len(t, callLogHandler(t, ExportUserLogs, 1, common.RoleCommonUser, recent), 3)
	})
}

func TestAcquireLogExportLock(t *testing.T) {
	for _, useRedis := range []bool{false, true} {
		t.Run(fmt.Sprintf("redis=%v", useRedis), func(t *testing.T) {
			previousRedis, previousClient := common.RedisEnabled, common.RDB
			common.RedisEnabled = useRedis
			if useRedis {
				server := miniredis.RunT(t)
				common.RDB = redis.NewClient(&redis.Options{Addr: server.Addr()})
				require.NoError(t, common.RDB.Ping(context.Background()).Err())
			}
			t.Cleanup(func() { common.RedisEnabled, common.RDB = previousRedis, previousClient })

			release, ok, err := service.AcquireLogExportLock(1)
			require.NoError(t, err)
			require.True(t, ok)
			_, ok, err = service.AcquireLogExportLock(1)
			require.NoError(t, err)
			assert.False(t, ok, "a second export of the same user must wait")
			releaseOther, ok, err := service.AcquireLogExportLock(2)
			require.NoError(t, err)
			assert.True(t, ok)
			releaseOther()
			release()
			releaseAgain, ok, err := service.AcquireLogExportLock(1)
			require.NoError(t, err)
			assert.True(t, ok, "a finished export frees the user")
			releaseAgain()
		})
	}
}

func TestWeeklyReportDatabaseMatrix(t *testing.T) {
	oldRate := operation_setting.USDExchangeRate
	operation_setting.USDExchangeRate = 6.7
	t.Cleanup(func() { operation_setting.USDExchangeRate = oldRate })
	forEachLogDatabase(t, func(t *testing.T, _ *gorm.DB) {
		// Monday midnight in Beijing follows Sunday 16:00 UTC.
		monday := time.Date(2026, 12, 27, 16, 0, 0, 0, time.UTC)
		start := monday.Unix()
		now := monday.Add(6*24*time.Hour + 23*time.Hour)
		logs := []model.Log{
			{UserId: 1, CreatedAt: start - 1, Type: model.LogTypeConsume, PromptTokens: 9999},
			{UserId: 1, CreatedAt: now.Unix() + 1, Type: model.LogTypeConsume, PromptTokens: 9999},
			{UserId: 1, CreatedAt: start, Type: model.LogTypeError, PromptTokens: 9999},
			{UserId: 1, CreatedAt: start, Type: model.LogTypeRefund, PromptTokens: 9999},
			{UserId: 1, CreatedAt: start, Type: model.LogTypeConsume, ModelName: "gpt", Group: "pro", PromptTokens: 100, Other: `{"group_ratio":0.8}`},
			{UserId: 1, CreatedAt: start + 1, Type: model.LogTypeConsume, ModelName: "gpt", Group: "other", CompletionTokens: 9},
			{UserId: 1, CreatedAt: start + 2, Type: model.LogTypeConsume, ModelName: "claude", Group: "fast", PromptTokens: 7},
			{UserId: 1, CreatedAt: start + 3, Type: model.LogTypeConsume, ModelName: "claude", Group: "fast", CompletionTokens: 5},
			{UserId: 1, CreatedAt: now.Unix(), Type: model.LogTypeConsume, ModelName: "gpt", Group: "pro", PromptTokens: 20, CompletionTokens: 3, Other: `{"group_ratio":0.16,"user_group_ratio":"0.13"}`},
			{UserId: 2, CreatedAt: start, Type: model.LogTypeConsume, ModelName: "glm", Group: "海外国模", PromptTokens: 15, Other: `{"group_ratio":0.13,"user_group_ratio":-1}`},
			{UserId: 3, CreatedAt: start, Type: model.LogTypeConsume, ModelName: "image", Group: "生图专用", Other: `{"group_ratio":0}`},
		}
		for i := range logs {
			logs[i].RequestId = fmt.Sprintf("weekly-%d", i)
			require.NoError(t, model.LOG_DB.Create(&logs[i]).Error)
		}

		report, err := model.GetWeeklyReport(t.Context(), 1, "default", now)
		require.NoError(t, err)
		assert.Equal(t, start, report.StartTime)
		assert.Equal(t, start+7*86400-1, report.EndTime)
		assert.EqualValues(t, 5, report.Calls)
		assert.EqualValues(t, 144, report.Tokens)
		assert.Equal(t, "gpt", report.Model)
		assert.Equal(t, "pro", report.Group)
		require.NotNil(t, report.Ratio)
		assert.Equal(t, 0.13, *report.Ratio)
		require.NotNil(t, report.SavingsPercent)
		assert.Equal(t, 98.06, *report.SavingsPercent)

		domestic, err := model.GetWeeklyReport(t.Context(), 2, "default", monday)
		require.NoError(t, err)
		require.NotNil(t, domestic.SavingsPercent)
		assert.Equal(t, 87.0, *domestic.SavingsPercent)
		free, err := model.GetWeeklyReport(t.Context(), 3, "default", monday)
		require.NoError(t, err)
		require.NotNil(t, free.OfficialRatio)
		assert.Equal(t, 6.7, *free.OfficialRatio)
		require.NotNil(t, free.SavingsPercent)
		assert.Equal(t, 100.0, *free.SavingsPercent)

		empty, err := model.GetWeeklyReport(t.Context(), 1, "default", monday.Add(7*24*time.Hour))
		require.NoError(t, err)
		assert.Zero(t, empty.Calls)
		assert.Nil(t, empty.SavingsPercent)

		// The handler must use the authenticated viewer even when another
		// account is explicitly requested. Keep this independent of the test week.
		require.NoError(t, model.LOG_DB.Create(&model.Log{
			UserId: 4, CreatedAt: time.Now().Unix(), Type: model.LogTypeConsume,
			RequestId: "self-week", ModelName: "private-model", Group: "国模", PromptTokens: 5,
			Other: `{"group_ratio":1.1,"admin_info":{"private":true}}`,
		}).Error)
		own := callLogHandler(t, GetWeeklyReport, 4, common.RoleCommonUser, "user_id=1&username=alice")[0]
		require.Equal(t, true, own["success"])
		data := own["data"].(map[string]any)
		assert.EqualValues(t, 1, data["calls"])
		assert.Equal(t, "private-model", data["model"])
		assert.EqualValues(t, -10, data["savings_percent"])
		assert.NotContains(t, data, "other")
	})
}

func TestModelGroupCacheDatabaseMatrix(t *testing.T) {
	forEachLogDatabase(t, func(t *testing.T, db *gorm.DB) {
		require.NoError(t, db.AutoMigrate(&model.QuotaData{}))
		now := time.Now().Unix()
		data := []model.QuotaData{
			{UserID: 1, Username: "alice", ModelName: "gpt", UseGroup: "fast", TokenID: 1, CreatedAt: now - 60, InputTokens: 100, CacheReadTokens: 100},
			{UserID: 1, Username: "alice", ModelName: "gpt", UseGroup: "fast", TokenID: 2, CreatedAt: now, InputTokens: 900, CacheReadTokens: 100},
			{UserID: 1, Username: "alice", ModelName: "gpt", UseGroup: "fast", TokenID: 3, CreatedAt: now, InputTokens: 0, CacheReadTokens: 500},
			{UserID: 1, Username: "alice", ModelName: "gpt", UseGroup: "basic", CreatedAt: now, InputTokens: 700, CacheReadTokens: 200},
			{UserID: 1, Username: "alice", ModelName: "gpt", UseGroup: "basic", CreatedAt: now - 7200, InputTokens: 4000, CacheReadTokens: 3000},
			{UserID: 2, Username: "bob", ModelName: "gpt", UseGroup: "fast", CreatedAt: now, InputTokens: 1100, CacheReadTokens: 1100},
			{UserID: 2, Username: "bob", ModelName: "claude", UseGroup: "basic", CreatedAt: now, InputTokens: 500, CacheReadTokens: 0},
			{UserID: 2, Username: "bob", ModelName: "unknown", UseGroup: "", CreatedAt: now, InputTokens: 900},
		}
		require.NoError(t, db.Create(&data).Error)
		query := fmt.Sprintf("start_timestamp=%d&end_timestamp=%d", now-3600, now+1)
		own := callLogHandler(t, GetSelfModelGroupCache, 1, common.RoleCommonUser, query+"&username=bob")[0]
		require.Equal(t, true, own["success"])
		assert.Equal(t, []any{
			map[string]any{"use_group": "fast", "model_name": "gpt", "input_tokens": 1000.0, "cache_read_tokens": 200.0},
			map[string]any{"use_group": "basic", "model_name": "gpt", "input_tokens": 700.0, "cache_read_tokens": 200.0},
		}, own["data"])
		admin := callLogHandler(t, GetAllModelGroupCache, 3, common.RoleAdminUser, query+"&username=alice")[0]
		assert.Equal(t, own["data"], admin["data"])
		all := callLogHandler(t, GetAllModelGroupCache, 3, common.RoleAdminUser, query)[0]
		require.Equal(t, true, all["success"])
		items := all["data"].([]any)
		require.Len(t, items, 3)
		assert.Equal(t, map[string]any{"use_group": "fast", "model_name": "gpt", "input_tokens": 2100.0, "cache_read_tokens": 1300.0}, items[0])
		assert.Equal(t, map[string]any{"use_group": "basic", "model_name": "claude", "input_tokens": 500.0, "cache_read_tokens": 0.0}, items[2])
	})
}

func TestContentReviewLogDatabaseMatrix(t *testing.T) {
	forEachLogDatabase(t, func(t *testing.T, db *gorm.DB) {
		now := time.Now().Unix()
		require.NoError(t, db.AutoMigrate(&model.ContentReview{}, &model.ContentReviewBlock{}, &model.ContentReviewSetting{}))
		seedExportLogs(t, db, model.LOG_DB, now)
		records := []model.ContentReview{
			{RequestID: "a-1", UserID: 1, CreatedAt: now - 300, Status: model.ReviewFlagged, Result: "private"},
			{RequestID: "a-2", UserID: 1, CreatedAt: now - 60, Status: model.ReviewPassed},
			{RequestID: "b-1", UserID: 2, CreatedAt: now - 200, Status: model.ReviewFlagged},
			{RequestID: "a-old", UserID: 1, CreatedAt: now - 86400, Status: model.ReviewFlagged},
		}
		require.NoError(t, db.Create(&records).Error)
		check := func(t *testing.T) {
			rows, total, err := model.GetAllLogs(model.LogFilter{FlaggedSince: now - 86400}, 0, 1)
			require.NoError(t, err)
			require.EqualValues(t, 2, total)
			require.Len(t, rows, 1)
			assert.Equal(t, "b-1", rows[0].RequestId)
			require.NoError(t, model.AttachContentReviewStatus(rows, now-86400, ""))
			assert.Equal(t, model.ReviewFlagged, rows[0].ReviewStatus)
			page, total, err := model.GetAllLogs(model.LogFilter{FlaggedSince: now - 86400}, 1, 1)
			require.NoError(t, err)
			require.EqualValues(t, 2, total)
			require.Len(t, page, 1)
			assert.Equal(t, "a-1", page[0].RequestId)
			rows, total, err = model.GetAllLogs(model.LogFilter{FlaggedSince: now - 86400, Username: "alice", Type: model.LogTypeConsume}, 0, 10)
			require.NoError(t, err)
			require.EqualValues(t, 1, total)
			require.Len(t, rows, 1)
			assert.Equal(t, "a-1", rows[0].RequestId)
			rows, total, err = model.GetAllLogs(model.LogFilter{Username: "alice"}, 0, 10)
			require.NoError(t, err)
			require.EqualValues(t, 3, total)
			require.Len(t, rows, 3)
			assert.Empty(t, rows[0].ReviewStatus)
			require.NoError(t, model.AttachContentReviewStatus(rows, now-86400, ""))
			assert.Equal(t, model.ReviewPassed, rows[0].ReviewStatus)
			assert.Equal(t, model.ReviewFlagged, rows[1].ReviewStatus)
			assert.Empty(t, rows[2].ReviewStatus)
			raw, err := common.Marshal(rows)
			require.NoError(t, err)
			assert.NotContains(t, string(raw), "private")
		}
		t.Run("separate", check)
		if !common.UsingLogDatabase(common.DatabaseTypeClickHouse) {
			old := model.LOG_DB
			t.Cleanup(func() { model.LOG_DB = old })
			require.NoError(t, db.AutoMigrate(&model.Log{}))
			var logs []model.Log
			require.NoError(t, old.Find(&logs).Error)
			require.NoError(t, db.Create(&logs).Error)
			model.LOG_DB = db
			t.Run("shared", check)
		}
		require.NoError(t, db.Create(&model.ContentReview{RequestID: "job", UserID: 1, CreatedAt: now, Status: model.ReviewQueued, DueAt: now}).Error)
		job, err := model.ClaimContentReview(now, now-86400, "")
		require.NoError(t, err)
		require.NotNil(t, job)
		second, err := model.ClaimContentReview(now, now-86400, "")
		require.NoError(t, err)
		assert.Nil(t, second)
		newLease, err := model.ClaimContentReview(now+181, now-86400, "")
		require.NoError(t, err)
		require.NotNil(t, newLease)
		require.NoError(t, job.Finish(model.ReviewPassed, "", 0))
		require.NoError(t, newLease.Finish(model.ReviewFlagged, "private", 0))
		saved, err := model.GetContentReview("job", now-86400)
		require.NoError(t, err)
		assert.Equal(t, model.ReviewFlagged, saved.Status)
	})
}

func TestContentReviewAccessRequiresRootSession(t *testing.T) {
	// This filter runs on the ordinary admin log route. It must enforce
	// root session access even if no requests have been archived yet.
	for _, tc := range []struct {
		role                    int
		pat, session, permitted bool
	}{
		{common.RoleAdminUser, false, true, false},
		{common.RoleRootUser, true, true, false},
		{common.RoleRootUser, false, false, false},
		{common.RoleRootUser, false, true, true},
	} {
		ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
		ctx.Request = httptest.NewRequest(http.MethodGet, "/api/log/?review_status=flagged", nil)
		ctx.Set("id", 1)
		ctx.Set("role", tc.role)
		ctx.Set("use_access_token", tc.pat)
		if tc.session {
			ctx.Set("session_id", "review-session")
		}
		ctx.Set("session_version", int64(1))
		ctx.Set("auth_version", int64(1))
		logs, _, err := adminUsageLogPage(ctx, common.GetPageQuery(ctx))
		if tc.permitted {
			require.NoError(t, err)
		} else {
			require.Error(t, err)
		}
		assert.Empty(t, logs)
	}
}

func TestContentReviewArchiveDownload(t *testing.T) {
	r := &model.ContentReview{RequestID: "review-download", MediaType: "application/json"}
	request := []byte(`{ "input": "original" }`)
	reply := &service.ReviewResponse{MediaType: "text/event-stream", Status: 200, Partial: true, Body: []byte("data: {\"reply\":\"回复\"}\r\n\r\n")}
	var dst bytes.Buffer
	require.NoError(t, writeReviewArchive(&dst, r, request, reply))
	reader, err := zip.NewReader(bytes.NewReader(dst.Bytes()), int64(dst.Len()))
	require.NoError(t, err)
	require.Len(t, reader.File, 3)
	files := map[string][]byte{}
	for _, file := range reader.File {
		stream, err := file.Open()
		require.NoError(t, err)
		files[file.Name], err = io.ReadAll(stream)
		require.NoError(t, err)
		require.NoError(t, stream.Close())
	}
	assert.Equal(t, request, files["request.json"])
	assert.Equal(t, reply.Body, files["response.sse"])
	var meta struct {
		ID    string                 `json:"request_id"`
		Reply service.ReviewResponse `json:"response"`
	}
	require.NoError(t, common.Unmarshal(files["metadata.json"], &meta))
	assert.Equal(t, r.RequestID, meta.ID)
	assert.True(t, meta.Reply.Partial)
	assert.Equal(t, reply.Status, meta.Reply.Status)
	assert.NotContains(t, string(files["metadata.json"]), "回复")
}
