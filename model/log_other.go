package model

import (
	"encoding/json"
	"maps"
	"slices"
	"strings"

	"github.com/QuantumNous/new-api/common"
)

const (
	logOtherAdminInfoKey    = "admin_info"
	logOtherRootInfoKey     = "root_info"
	logOtherAuditInfoKey    = "audit_info"
	logOtherContentPartsKey = "content_parts"
)

// legacySensitiveLogOtherKeys are historical top-level fields that must never
// be written via SetPublic and must be stripped from user-visible projections.
var legacySensitiveLogOtherKeys = []string{
	"channel_id",
	"channel_name",
	"channel_type",
	"reject_reason",
}

type logOtherVisibility int

const (
	logOtherVisibilityUser logOtherVisibility = iota
	logOtherVisibilityAdmin
	logOtherVisibilityRoot
)

// LogOther separates usage-log metadata by the audience allowed to see it.
// Its maps stay private so callers cannot accidentally place privileged fields
// in the user-visible top level.
type LogOther struct {
	public    map[string]any
	adminInfo map[string]any
	rootInfo  map[string]any
	auditInfo map[string]any
}

func NewLogOther() *LogOther {
	return &LogOther{}
}

func isReservedLogOtherKey(key string) bool {
	switch key {
	case logOtherAdminInfoKey, logOtherRootInfoKey, logOtherAuditInfoKey:
		return true
	default:
		return slices.Contains(legacySensitiveLogOtherKeys, key)
	}
}

// SetPublic records metadata that log owners may receive from self/token log APIs.
// It rejects role-scoped and legacy-sensitive keys so new writers cannot recreate
// the historical channel/reject-reason leak.
func (o *LogOther) SetPublic(key string, value any) bool {
	if o == nil || key == "" || isReservedLogOtherKey(key) {
		return false
	}
	if o.public == nil {
		o.public = make(map[string]any)
	}
	o.public[key] = value
	return true
}

func (o *LogOther) MergePublic(values map[string]any) {
	for key, value := range values {
		o.SetPublic(key, value)
	}
}

// setContent stores structured content under content_parts, which the web
// console renders in the viewer's language, and returns the English text kept
// in the content column for exports and API callers.
// CacheTokens returns the cached prompt tokens recorded for the request.
func (o *LogOther) CacheTokens() int {
	if o == nil {
		return 0
	}
	cacheTokens, _ := o.public["cache_tokens"].(int)
	return cacheTokens
}

// InputTokens returns the request's total input tokens, counted like the
// usage log cache hit column: Anthropic usage reports prompt tokens without
// cache reads and writes, so those are added back.
func (o *LogOther) InputTokens(promptTokens int) int {
	if o == nil {
		return promptTokens
	}
	semantic, _ := o.public["usage_semantic"].(string)
	claude, _ := o.public["claude"].(bool)
	if semantic != "anthropic" && !claude {
		return promptTokens
	}
	cacheWriteTokens, ok := o.public["cache_write_tokens"].(int)
	if !ok {
		tokens5m, has5m := o.public["cache_creation_tokens_5m"].(int)
		tokens1h, has1h := o.public["cache_creation_tokens_1h"].(int)
		if has5m || has1h {
			cacheWriteTokens = tokens5m + tokens1h
		} else {
			cacheWriteTokens, _ = o.public["cache_creation_tokens"].(int)
		}
	}
	return promptTokens + o.CacheTokens() + cacheWriteTokens
}

// LogCacheHitRate returns the cache hit rate, in percent, of a stored log
// from its prompt tokens and other field, counted like the usage log cache
// hit column, and whether the log had input tokens at all. Unreadable fields
// count as no cache.
func LogCacheHitRate(promptTokens int, otherJSON string) (float64, bool) {
	type cacheFields struct {
		CacheTokens           *int   `json:"cache_tokens"`
		CacheWriteTokens      *int   `json:"cache_write_tokens"`
		CacheCreationTokens   *int   `json:"cache_creation_tokens"`
		CacheCreationTokens5m *int   `json:"cache_creation_tokens_5m"`
		CacheCreationTokens1h *int   `json:"cache_creation_tokens_1h"`
		UsageSemantic         string `json:"usage_semantic"`
		Claude                bool   `json:"claude"`
	}
	var stored cacheFields
	if otherJSON != "" && common.UnmarshalJsonStr(otherJSON, &stored) != nil {
		stored = cacheFields{}
	}
	other := NewLogOther()
	for key, value := range map[string]*int{
		"cache_tokens":             stored.CacheTokens,
		"cache_write_tokens":       stored.CacheWriteTokens,
		"cache_creation_tokens":    stored.CacheCreationTokens,
		"cache_creation_tokens_5m": stored.CacheCreationTokens5m,
		"cache_creation_tokens_1h": stored.CacheCreationTokens1h,
	} {
		if value != nil {
			other.SetPublic(key, *value)
		}
	}
	other.SetPublic("usage_semantic", stored.UsageSemantic)
	other.SetPublic("claude", stored.Claude)
	input := other.InputTokens(promptTokens)
	if input <= 0 {
		return 0, false
	}
	return min(100, max(0, float64(other.CacheTokens())*100/float64(input))), true
}

func (o *LogOther) setContent(parts []*common.Message) string {
	if len(parts) == 0 {
		return ""
	}
	o.SetPublic(logOtherContentPartsKey, parts)
	texts := make([]string, 0, len(parts))
	for _, part := range parts {
		texts = append(texts, part.Error())
	}
	return strings.Join(texts, ", ")
}

func (o *LogOther) SetAdmin(key string, value any) bool {
	if o == nil || key == "" {
		return false
	}
	if o.adminInfo == nil {
		o.adminInfo = make(map[string]any)
	}
	o.adminInfo[key] = value
	return true
}

func (o *LogOther) MergeAdmin(values map[string]any) {
	for key, value := range values {
		o.SetAdmin(key, value)
	}
}

func (o *LogOther) SetRoot(key string, value any) bool {
	if o == nil || key == "" {
		return false
	}
	if o.rootInfo == nil {
		o.rootInfo = make(map[string]any)
	}
	o.rootInfo[key] = value
	return true
}

func (o *LogOther) MergeRoot(values map[string]any) {
	for key, value := range values {
		o.SetRoot(key, value)
	}
}

func (o *LogOther) SetAudit(key string, value any) bool {
	if o == nil || key == "" {
		return false
	}
	if o.auditInfo == nil {
		o.auditInfo = make(map[string]any)
	}
	o.auditInfo[key] = value
	return true
}

func (o *LogOther) MergeAudit(values map[string]any) {
	for key, value := range values {
		o.SetAudit(key, value)
	}
}

func copyLogOtherMap(values map[string]any) map[string]any {
	if len(values) == 0 {
		return nil
	}
	copyValues := make(map[string]any, len(values))
	maps.Copy(copyValues, values)
	return copyValues
}

func (o *LogOther) toMap() map[string]any {
	result := make(map[string]any)
	if o == nil {
		return result
	}

	maps.Copy(result, o.public)
	if adminInfo := copyLogOtherMap(o.adminInfo); len(adminInfo) > 0 {
		result[logOtherAdminInfoKey] = adminInfo
	}
	if auditInfo := copyLogOtherMap(o.auditInfo); len(auditInfo) > 0 {
		result[logOtherAuditInfoKey] = auditInfo
	}
	if rootInfo := copyLogOtherMap(o.rootInfo); len(rootInfo) > 0 {
		result[logOtherRootInfoKey] = rootInfo
	}
	return result
}

func (o *LogOther) jsonString(privateRequestIP string) string {
	if o == nil && privateRequestIP == "" {
		return ""
	}
	values := o.toMap()
	if privateRequestIP != "" {
		admin, ok := values[logOtherAdminInfoKey].(map[string]any)
		if !ok {
			admin = make(map[string]any)
			values[logOtherAdminInfoKey] = admin
		}
		admin["request_ip"] = privateRequestIP
	}
	data, err := common.Marshal(values)
	if err != nil {
		common.SysError(common.LogText("failed to marshal log other: %s", err.Error()))
		return ""
	}
	return string(data)
}

// JSONString returns the complete stored representation, including all
// privileged scopes. API projections must use the role-specific formatter.
func (o *LogOther) JSONString() string {
	return o.jsonString("")
}

// Snapshot returns a detached top-level view for tests and read-only
// inspection. Mutating it cannot add or replace fields in LogOther.
func (o *LogOther) Snapshot() map[string]any {
	if o == nil {
		return nil
	}
	return o.toMap()
}

func (o *LogOther) MarshalJSON() ([]byte, error) {
	return common.Marshal(o.toMap())
}

func normalizeLegacyRejectReason(values map[string]json.RawMessage) bool {
	rejectReason, ok := values["reject_reason"]
	if !ok {
		return false
	}

	adminInfo := make(map[string]json.RawMessage)
	if rawAdminInfo, exists := values[logOtherAdminInfoKey]; exists {
		_ = common.Unmarshal(rawAdminInfo, &adminInfo)
	}
	if adminInfo == nil {
		adminInfo = make(map[string]json.RawMessage)
	}
	if _, exists := adminInfo["reject_reason"]; !exists {
		adminInfo["reject_reason"] = rejectReason
	}
	encodedAdminInfo, err := common.Marshal(adminInfo)
	if err != nil {
		return false
	}
	values[logOtherAdminInfoKey] = encodedAdminInfo
	delete(values, "reject_reason")
	return true
}

// projectMetadata applies the role projection while keeping untouched JSON
// values as RawMessage. This preserves integers larger than JavaScript's safe
// range instead of round-tripping them through float64.
func (log *Log) projectMetadata(visibility logOtherVisibility) {
	if visibility == logOtherVisibilityUser && log.ipFromAdminInfo {
		log.Ip = ""
		log.ipFromAdminInfo = false
	}
	if log.Other == "" {
		return
	}

	var values map[string]json.RawMessage
	if err := common.UnmarshalJsonStr(log.Other, &values); err != nil {
		if visibility != logOtherVisibilityRoot {
			log.Other = "{}"
		}
		return
	}

	changed := false
	if visibility == logOtherVisibilityUser {
		for _, key := range []string{logOtherAdminInfoKey, logOtherRootInfoKey, logOtherAuditInfoKey} {
			if _, exists := values[key]; exists {
				delete(values, key)
				changed = true
			}
		}
		for _, key := range legacySensitiveLogOtherKeys {
			if _, exists := values[key]; exists {
				delete(values, key)
				changed = true
			}
		}
	} else {
		if raw, ok := values[logOtherAdminInfoKey]; ok && log.Ip == "" && (log.Type == LogTypeConsume || log.Type == LogTypeError) {
			var admin struct {
				RequestIP string `json:"request_ip"`
			}
			if common.Unmarshal(raw, &admin) == nil && admin.RequestIP != "" {
				log.Ip = admin.RequestIP
				log.ipFromAdminInfo = true
			}
		}
		changed = normalizeLegacyRejectReason(values)
		if visibility == logOtherVisibilityAdmin {
			if _, exists := values[logOtherRootInfoKey]; exists {
				delete(values, logOtherRootInfoKey)
				changed = true
			}
		}
	}

	if !changed {
		return
	}
	formatted, err := common.Marshal(values)
	if err != nil {
		if visibility != logOtherVisibilityRoot {
			log.Other = "{}"
		}
		return
	}
	log.Other = string(formatted)
}
