package model

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestValidateOptionValueRejectsInvalidMaxTokenAutoGroups(t *testing.T) {
	for _, value := range []string{"", "0", "-1", "1.5", "invalid"} {
		t.Run(value, func(t *testing.T) {
			assert.Error(t, validateOptionValue("MaxTokenAutoGroups", value))
		})
	}
	require.NoError(t, validateOptionValue("MaxTokenAutoGroups", "999999"))
}

func TestValidateOptionValueRejectsSystemTaskRetentionBelowOneDay(t *testing.T) {
	for _, value := range []string{"", "0", "-1", "1.5", "invalid"} {
		t.Run(value, func(t *testing.T) {
			assert.Error(t, validateOptionValue("system_task_setting.retention_days", value))
		})
	}
	require.NoError(t, validateOptionValue("system_task_setting.retention_days", "1"))
	require.NoError(t, validateOptionValue("system_task_setting.retention_days", "30"))
}

func TestValidateInvoiceExchangeRate(t *testing.T) {
	for _, value := range []string{"0", "-1", "NaN", "Inf", "1e999", ""} {
		assert.Error(t, validateOptionValue("invoice_setting.admin_credit_cny_per_usd", value), value)
	}
	require.NoError(t, validateOptionValue("invoice_setting.admin_credit_cny_per_usd", "6.9875"))
}

func TestValidateInvoiceMinimumRecharge(t *testing.T) {
	const key = "invoice_setting.minimum_recharge_cny"
	for _, value := range []string{"", "1e3", "-1", "NaN", ".01", "1.001", "90071992547409.92"} {
		assert.Error(t, validateOptionValue(key, value), value)
	}
	for _, value := range []string{"0", "0.01", "50", "17.12", "90071992547409.91"} {
		assert.NoError(t, validateOptionValue(key, value), value)
	}
}
