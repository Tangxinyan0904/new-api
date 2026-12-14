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
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'
import { formatQuota } from '@/lib/format'
import { useAuthStore } from '@/stores/auth-store'

import { ChannelCosts } from '..'
import { useLowUpstreamBalanceCount } from '../hooks/use-upstream-report'

let client: QueryClient
const stats = '/api/channel-cost/stats'
const upstream = '/api/channel-cost/upstream'

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 11, 14, 11, 0, 0))
  useAuthStore.getState().auth.setUser({ id: 1, username: 'admin', role: 100 })
  client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false, staleTime: 10_000 },
    },
  })
})

afterEach(() => {
  cleanup()
  client.clear()
  useAuthStore.getState().auth.reset()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function renderCosts(withUpstream = true, manualBill?: () => Promise<void>) {
  let usage = 0
  let cost = 0
  const get = vi.spyOn(api, 'get').mockImplementation(async (url, config) => {
    if (url === stats) {
      usage += 2_000_000
      const amount = { quota: usage, base_quota: usage }
      const channel = {
        id: 1,
        name: 'relay',
        type: 1,
        status: 1,
        ratio: 0.5,
        upstream_billing: withUpstream ? { kind: 'newapi', usd_rate: 1 } : null,
        newapi_login: null,
        today: amount,
        yesterday: amount,
        week: amount,
      }
      return {
        data: {
          success: true,
          data: {
            log_consume_enabled: true,
            groups: [{ name: 'default', ratio: 1, channels: [channel] }],
          },
        },
      }
    }
    if (url !== upstream) throw new Error('Unexpected endpoint')
    const params = config?.params as { refresh?: boolean } | undefined
    if (params?.refresh) await manualBill?.()
    cost += 500_000
    const amount = { usd: cost / 500_000, quota: cost }
    return {
      data: {
        success: true,
        data: {
          accounts: [],
          channels: [
            {
              channel_id: 1,
              kind: 'newapi',
              error: null,
              fetched_at: Date.now() / 1000,
              today: amount,
              yesterday: amount,
              week: amount,
            },
          ],
        },
      },
    }
  })
  render(
    <QueryClientProvider client={client}>
      <ChannelCosts />
    </QueryClientProvider>
  )
  return get
}

async function advance(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
  // React Query schedules notifications for the dependent upstream query.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1)
  })
}

it('updates local usage and profit alongside each five-minute bill', async () => {
  const get = renderCosts()
  await advance()
  const today = within(screen.getByTestId('cost-summary-today'))
  expect(today.getByText(formatQuota(1_500_000))).toBeInTheDocument()
  await advance(300_000)
  await advance(300_000)
  expect(get.mock.calls.filter(([url]) => url === upstream)).toHaveLength(3)
  expect(get.mock.calls.filter(([url]) => url === stats)).toHaveLength(3)
  expect(today.getByText(formatQuota(6_000_000))).toBeInTheDocument()
  expect(today.getByText(formatQuota(4_500_000))).toBeInTheDocument()
})

it('refreshes both sources on demand and bypasses only the upstream bill cache', async () => {
  const get = renderCosts()
  await advance()
  expect(
    screen.getByRole('button', { name: 'Refresh upstream bills' })
  ).toBeEnabled()
  get.mockClear()
  fireEvent.click(
    screen.getByRole('button', { name: 'Refresh upstream bills' })
  )
  await advance()
  expect(get).toHaveBeenCalledTimes(2)
  expect(get).toHaveBeenCalledWith(upstream, {
    params: expect.objectContaining({ refresh: true }),
  })
  expect(get).toHaveBeenCalledWith(stats, {
    params: expect.objectContaining({
      today_start: new Date(2026, 11, 14).getTime() / 1000,
    }),
  })
  const today = within(screen.getByTestId('cost-summary-today'))
  expect(today.getByText(formatQuota(3_000_000))).toBeInTheDocument()
})

it('keeps a pending manual bill as the only upstream request when the poll is due', async () => {
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  const get = renderCosts(true, () => pending)
  renderHook(useLowUpstreamBalanceCount, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  })
  await advance()
  await advance(299_000)
  const button = screen.getByRole('button', { name: 'Refresh upstream bills' })
  get.mockClear()
  fireEvent.click(button)
  await advance(2_000)
  expect(button).toBeDisabled()
  release()
  await advance()
  expect(button).toBeEnabled()
  expect(get.mock.calls.filter(([url]) => url === upstream)).toHaveLength(1)
  expect(get.mock.calls.filter(([url]) => url === stats)).toHaveLength(1)
  await advance(300_000)
  const bills = get.mock.calls.filter(([url]) => url === upstream)
  expect(bills).toHaveLength(2)
  expect(get.mock.calls.filter(([url]) => url === stats)).toHaveLength(2)
  expect(bills[1]?.[1]?.params).not.toMatchObject({ refresh: true })
})

it('uses the configured estimate instead of a stale bill when a refresh fails, then recovers', async () => {
  renderCosts(true, async () => {
    throw new Error('Upstream is offline')
  })
  await advance()
  fireEvent.click(
    screen.getByRole('button', { name: 'Refresh upstream bills' })
  )
  await advance()
  const today = within(screen.getByTestId('cost-summary-today'))
  expect(
    screen.getByText(/Some upstream bills are unavailable/)
  ).toBeInTheDocument()
  expect(today.getByText(formatQuota(4_000_000))).toBeInTheDocument()
  // The cost ratio of 0.5 leaves equal amounts for cost and profit.
  expect(today.getAllByText(formatQuota(2_000_000))).toHaveLength(2)
  await advance(300_000)
  expect(screen.queryByText(/Some upstream bills are unavailable/)).toBeNull()
  expect(today.getByText(formatQuota(5_000_000))).toBeInTheDocument()
})

it('rolls local usage and bills to the same day when the page stays open past midnight', async () => {
  vi.setSystemTime(new Date(2026, 11, 14, 23, 58))
  const get = renderCosts()
  await advance()
  get.mockClear()
  await advance(120_000)
  const starts = {
    today_start: new Date(2026, 11, 15).getTime() / 1000,
    yesterday_start: new Date(2026, 11, 14).getTime() / 1000,
    week_start: new Date(2026, 11, 9).getTime() / 1000,
  }
  expect(get).toHaveBeenCalledWith(stats, { params: starts })
  expect(get).toHaveBeenCalledWith(upstream, {
    params: expect.objectContaining(starts),
  })
})

it('updates the local figures even when no channel reads upstream bills', async () => {
  const get = renderCosts(false)
  await advance()
  await advance(300_000)
  expect(get.mock.calls.map(([url]) => url)).toEqual([stats, stats])
  expect(
    screen.queryByRole('button', { name: 'Refresh upstream bills' })
  ).toBeNull()
  expect(
    within(screen.getByTestId('cost-summary-today')).getByText(
      formatQuota(4_000_000)
    )
  ).toBeInTheDocument()
})
