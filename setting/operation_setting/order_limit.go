package operation_setting

import (
	"sync/atomic"

	"github.com/QuantumNous/new-api/common"
)

const (
	OrderLimitOptionKey   = "order_limit"
	MaxOrderWindowMinutes = 1440
	MaxOrdersInWindow     = 1000
)

type OrderLimit struct {
	Enabled       bool `json:"enabled"`
	WindowMinutes int  `json:"window_minutes"`
	MaxOrders     int  `json:"max_orders"`
}

// Publish the window and count together so checkout never uses a partial edit.
var orderLimit atomic.Pointer[OrderLimit]

func GetOrderLimit() OrderLimit {
	if config := orderLimit.Load(); config != nil {
		return *config
	}
	return OrderLimit{WindowMinutes: 10, MaxOrders: 5}
}

func ParseOrderLimit(value string) (OrderLimit, error) {
	var input struct {
		Enabled       *bool `json:"enabled"`
		WindowMinutes int   `json:"window_minutes"`
		MaxOrders     int   `json:"max_orders"`
	}
	if common.UnmarshalJsonStr(value, &input) != nil || input.Enabled == nil ||
		input.WindowMinutes < 1 || input.WindowMinutes > MaxOrderWindowMinutes ||
		input.MaxOrders < 1 || input.MaxOrders > MaxOrdersInWindow {
		return OrderLimit{}, common.NewMessage("Set a window of 1 to 1440 minutes and a limit of 1 to 1000 orders.")
	}
	return OrderLimit{Enabled: *input.Enabled, WindowMinutes: input.WindowMinutes, MaxOrders: input.MaxOrders}, nil
}

func LoadOrderLimit(value string) error {
	config, err := ParseOrderLimit(value)
	if err != nil {
		return err
	}
	orderLimit.Store(&config)
	return nil
}
