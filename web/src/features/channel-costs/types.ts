/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
/** Usage in quota units: charged, and at the original price (before the group ratio). */
export interface ChannelCostUsage {
  quota: number
  base_quota: number
}

export interface ChannelCostChannel {
  id: number
  name: string
  type: number
  status: number
  /** Cost ratio shared by all the channel's groups; null when none was entered. */
  ratio: number | null
  /** Set when the cost is read from the upstream's bill instead. */
  upstream_billing: ChannelUpstreamBilling | null
  /** Set when a new-api login is saved for the channel's upstream address. */
  newapi_login: ChannelNewAPILogin | null
  today: ChannelCostUsage
  yesterday: ChannelCostUsage
  week: ChannelCostUsage
}

export type UpstreamBillingKind = 'sub2api' | 'newapi'

export interface SharedBillingAccount {
  id: string
  version: number
  name: string
  kind: UpstreamBillingKind
  panel_url: string
  usd_rate: number
  channel_ids: number[]
}

export type BillingAccountInput = Omit<
  SharedBillingAccount,
  'id' | 'version'
> & {
  username: string
  password: string
  version?: number
}

export interface ChannelUpstreamBilling {
  accounts?: Pick<SharedBillingAccount, 'id' | 'name' | 'kind' | 'usd_rate'>[]
  kind: UpstreamBillingKind | 'mixed'
  auth_method?: 'token' | 'password' | 'account'
  account_id?: string
  account_name?: string
  /** True when this channel's saved account credentials can be reused. */
  has_password?: boolean
  /** How many of this site's dollars one upstream dollar is worth. */
  usd_rate: number
}

/**
 * The new-api login saved for an upstream address, shared by every new-api
 * channel on it. The access token is never sent back.
 */
export interface ChannelNewAPILogin {
  upstream_user_id: number
  /** The other channels on the address that read their bill with it. */
  shared_with: { id: number; name: string }[]
}

/** An upstream charge in the upstream's dollars and in this site's quota units. */
export interface UpstreamCostAmount {
  usd: number
  quota: number
}

export interface UpstreamChargeShare {
  account_ref: string
  usd_rate: number
  today: UpstreamCostAmount
  yesterday: UpstreamCostAmount
  week: UpstreamCostAmount
}

export interface ChannelUpstreamCost {
  /** From the matched upstream key. The converted target is never a charge. */
  group_rate?: {
    name?: string
    ratio: number
    usd_rate: number
    cost_ratio: number
  }
  shares?: UpstreamChargeShare[]
  channel_id: number
  kind: UpstreamBillingKind | 'mixed'
  /** Why the upstream could not be read; the amounts are then zero. */
  error: { key: string; params?: Record<string, unknown> } | null
  fetched_at: number
  today: UpstreamCostAmount
  yesterday: UpstreamCostAmount
  week: UpstreamCostAmount
}

/** How long an upstream account's balance lasts at its recent spending. */
export interface ChannelUpstreamAccount {
  ref: string
  last_success_at?: number
  missing_balance?: boolean
  error?: ChannelUpstreamCost['error']
  account_id?: string
  account_name?: string
  kind: UpstreamBillingKind
  base_url: string
  channel_ids: number[]
  /** Balance and daily spend are in the upstream's dollars. */
  balance: number
  daily_spend: number
  /** Null when nothing was spent recently. */
  days_left: number | null
  /** The balance is used up or lasts less than a day. */
  low: boolean
}

export interface ChannelUpstreamReport {
  channels: ChannelUpstreamCost[]
  accounts: ChannelUpstreamAccount[]
}

export type ChannelUpstreamBillingInput =
  | {
      /** Empty goes back to the cost ratio. */
      kind: UpstreamBillingKind | ''
      usd_rate: number
      upstream_user_id: number
      /** Empty uses the token saved for the channel's upstream address. */
      access_token: string
    }
  | {
      kind: UpstreamBillingKind
      usd_rate: number
      auth_method: 'password'
      /** Leave both empty to keep this channel's existing login. */
      username: string
      password: string
    }

export interface ChannelCostGroup {
  name: string
  /** The group's configured ratio; null when it has none. */
  ratio: number | null
  channels: ChannelCostChannel[]
}

export interface CostTrendPoint {
  start: number
  used: number
  cost: number | null
  cumulative_cost: number | null
  estimated: boolean
}

export interface CostCollectionRun {
  started_at: number
  finished_at: number
  accounts: {
    ref: string
    kind: UpstreamBillingKind
    name: string
    error?: ChannelUpstreamCost['error']
    last_success_at?: number
  }[]
}

export interface CostComparison {
  used: number
  cost: number
  estimated: boolean
}

export interface CostSnapshot {
  today_start: number
  started_at: number
  finished_at: number
  next_at: number
  runs: CostCollectionRun[]
  series: Record<ChannelCostRange, CostTrendPoint[]>
  comparison: Partial<Record<ChannelCostRange, CostComparison>>
}

export interface ChannelCostSettings {
  margin_alert_points: number
  channel_ratios: Record<string, number>
}

export interface ChannelCostStats {
  settings: ChannelCostSettings
  snapshot: CostSnapshot | null
  upstream: ChannelUpstreamReport
  available_channels?: { id: number; name: string }[]
  log_consume_enabled: boolean
  groups: ChannelCostGroup[]
}

export type ChannelCostRange = 'today' | 'yesterday' | 'week'

/** Used amount, cost and profit of one range, all in quota units. */
export interface ChannelCostFigures {
  used: number
  cost: number
  profit: number
}

export interface ApiResponse<T = unknown> {
  success: boolean
  message?: string
  message_key?: string
  data?: T
}
