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

import type {
  ChannelCostChannel,
  ChannelCostFigures,
  ChannelCostGroup,
  ChannelCostRange,
  ChannelCostSettings,
  ChannelUpstreamAccount,
  ChannelUpstreamCost,
  ChannelUpstreamReport,
  UpstreamCostAmount,
} from '../types'
import {
  allocateUpstreamCosts,
  channelCostFigures,
  upstreamShareKey,
} from './channel-cost-math'

export type Dimension = 'group' | 'channel'

export type CostPanel =
  | { type: Dimension | 'account'; key: string }
  | { type: 'accounts' | 'records' | 'rules' }

export interface Allocation extends UpstreamCostAmount {
  ref: string
  rate: number
}

export interface CostPart extends ChannelCostFigures {
  group: ChannelCostGroup
  channel: ChannelCostChannel
  estimated: boolean
  allocations: Allocation[]
}

export interface ProfitCheck {
  ratio: number
  expectedCost: number
  expectedProfit: number
  expectedMargin: number | null
  // A positive gap means that the channel earned less than expected.
  shortfall: number | null
  alert: boolean
}

export interface CostRow extends ChannelCostFigures {
  check?: ProfitCheck
  key: string
  mode: Dimension
  name: string
  parts: CostPart[]
  estimated: boolean
  margin: number | null
}

export function profitMargin(used: number, profit: number) {
  return used > 0 ? (100 * profit) / used : null
}

export function totalCosts(items: ChannelCostFigures[]) {
  let used = 0
  let cost = 0
  for (const item of items) {
    used += item.used
    cost += item.cost
  }
  const profit = used - cost
  return { used, cost, profit, margin: profitMargin(used, profit) }
}

function buildRows(
  entries: Map<string, CostPart[]>,
  mode: Dimension
): CostRow[] {
  return Array.from(entries, ([key, parts]) => ({
    key,
    mode,
    parts,
    name: mode === 'group' ? key : parts[0].channel.name,
    estimated: parts.some(
      (p) =>
        p.estimated &&
        (p.used !== 0 || p.cost !== 0 || p.channel.upstream_billing !== null)
    ),
    ...totalCosts(parts),
  }))
}

// Compare one whole channel, not each group under it. Each part already
// carries its original-price usage, including any per-user discounts.
function checkProfit(
  row: CostRow,
  range: ChannelCostRange,
  settings: ChannelCostSettings,
  bill?: ChannelUpstreamCost
): ProfitCheck | undefined {
  const ratio =
    settings.channel_ratios[row.key] ??
    (!bill?.error ? bill?.group_rate?.cost_ratio : undefined)
  if (ratio === undefined) return undefined
  const original = row.parts.reduce(
    (sum, p) => sum + p.channel[range].base_quota,
    0
  )
  const expectedCost = original * ratio
  const expectedProfit = row.used - expectedCost
  const expectedMargin = profitMargin(row.used, expectedProfit)
  // An estimate cannot verify itself. Avoid division for zero/negative net
  // usage and compare without rounding the displayed margins first.
  const shortfall =
    !row.estimated && row.used > 0
      ? (100 * (row.cost - expectedCost)) / row.used
      : null
  const limit = settings.margin_alert_points
  const tolerance = Number.EPSILON * Math.max(1, limit) * 8
  return {
    ratio,
    expectedCost,
    expectedProfit,
    expectedMargin,
    shortfall,
    alert:
      shortfall !== null && shortfall > 0 && shortfall + tolerance >= limit,
  }
}

export function upstreamName(a: ChannelUpstreamAccount) {
  if (a.account_name) return a.account_name
  return a.base_url.replace(/^https?:\/\//i, '') || a.kind
}

// Both views consume the same group/channel intersections. Account shares
// are already reconciled by key ownership and converted by the collector.
export function buildCostReport(
  groups: ChannelCostGroup[],
  upstream: ChannelUpstreamReport,
  range: ChannelCostRange,
  settings?: ChannelCostSettings
) {
  const bills = new Map(upstream.channels.map((b) => [b.channel_id, b]))
  const accounts = new Map(upstream.accounts.map((a) => [a.ref, a]))
  const shares = allocateUpstreamCosts(groups, upstream.channels)
  const byGroup = new Map<string, CostPart[]>()
  const byChannel = new Map<string, CostPart[]>()
  let estimate = 0
  for (const group of groups) {
    const members: CostPart[] = []
    for (const channel of group.channels) {
      const share = shares.get(upstreamShareKey(group.name, channel.id))?.[
        range
      ]
      const figures = channelCostFigures(channel, range, share)
      const bill = bills.get(channel.id)
      const allocations: Allocation[] = []
      if (share === undefined) {
        estimate += figures.cost
      } else if (bill && !bill.error) {
        const factor = bill[range].quota ? share / bill[range].quota : 0
        for (const item of bill.shares ?? []) {
          allocations.push({
            ref: item.account_ref,
            rate: item.usd_rate,
            quota: item[range].quota * factor,
            usd: item[range].usd * factor,
          })
        }
      }
      const part = {
        group,
        channel,
        ...figures,
        estimated: share === undefined,
        allocations,
      }
      members.push(part)
      const key = String(channel.id)
      const list = byChannel.get(key) ?? []
      list.push(part)
      byChannel.set(key, list)
    }
    if (members.length) byGroup.set(group.name, members)
  }
  const group = buildRows(byGroup, 'group')
  const channel = buildRows(byChannel, 'channel')
  if (settings) {
    for (const row of channel) {
      row.check = checkProfit(
        row,
        range,
        settings,
        bills.get(row.parts[0].channel.id)
      )
    }
  }
  const alerts = channel
    .filter((item) => item.check?.alert)
    .sort((a, b) => (b.check?.shortfall ?? 0) - (a.check?.shortfall ?? 0))
  return {
    range,
    alerts,
    group,
    channel,
    accounts,
    bills,
    shares,
    estimate,
    estimated: group.some((r) => r.estimated),
    total: totalCosts(group),
  }
}

export type CostReport = ReturnType<typeof buildCostReport>

export function accountBreakdown(row: CostRow) {
  const totals = new Map<string, Allocation>()
  for (const p of row.parts) {
    for (const item of p.allocations) {
      const existing = totals.get(item.ref)
      if (existing) {
        existing.quota += item.quota
        existing.usd += item.usd
      } else totals.set(item.ref, { ...item })
    }
  }
  return totals
}
