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
import i18next from 'i18next'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { toIntlLocale } from '@/i18n/languages'
import { api } from '@/lib/api'
import { formatQuota } from '@/lib/format'
import { useAuthStore } from '@/stores/auth-store'

import { ChannelCosts } from '..'
import { useCostFormat } from '../hooks/use-cost-format'
import type { ChannelCostStats } from '../types'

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

function report(used = 2_000_000, failed = false): ChannelCostStats {
  const now = Date.now() / 1000
  const today = now - ((now + 28800) % 86400)
  const usage = { quota: used, base_quota: used }
  const other = { quota: 500_000, base_quota: 500_000 }
  const amount = { quota: 500_000, usd: 1 }
  const point = {
    start: today,
    used,
    cost: null,
    cumulative_cost: null,
    estimated: failed,
  }
  return {
    settings: { margin_alert_points: 10, channel_ratios: {} },
    log_consume_enabled: true,
    groups: [
      {
        name: 'premium',
        ratio: 1,
        channels: [
          {
            id: 1,
            name: 'relay',
            type: 1,
            status: 1,
            ratio: 0.5,
            upstream_billing: { kind: 'newapi', usd_rate: 1 },
            newapi_login: null,
            today: usage,
            yesterday: other,
            week: usage,
          },
        ],
      },
    ],
    upstream: {
      accounts: [],
      channels: [
        {
          channel_id: 1,
          kind: 'newapi',
          error: failed ? { key: 'unavailable' } : null,
          fetched_at: now,
          today: amount,
          yesterday: amount,
          week: amount,
        },
      ],
    },
    snapshot: {
      today_start: today,
      started_at: now,
      finished_at: now,
      next_at: now + 300,
      comparison: {},
      runs: [{ started_at: now, finished_at: now, accounts: [] }],
      series: {
        today: [point],
        yesterday: [{ ...point, start: today - 86400 }],
        week: [point],
      },
    },
  }
}

function renderCosts() {
  render(
    <QueryClientProvider client={client}>
      <ChannelCosts />
    </QueryClientProvider>
  )
}

async function advance(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1)
  })
}

function value(label: string) {
  return within(screen.getByRole('region', { name: label }))
}

it('reads a single report and switches periods, dimensions and details locally', async () => {
  const get = vi
    .spyOn(api, 'get')
    .mockResolvedValue({ data: { success: true, data: report() } })
  renderCosts()
  await advance()
  expect(value('Site usage').getByText(formatQuota(2_000_000))).toBeVisible()
  expect(value('Profit').getByText(formatQuota(1_500_000))).toBeVisible()
  fireEvent.click(screen.getByText('Yesterday'))
  expect(value('Site usage').getByText(formatQuota(500_000))).toBeVisible()
  fireEvent.click(screen.getByText('By channel'))
  fireEvent.click(
    screen.getByRole('button', { name: 'View details for relay' })
  )
  await advance()
  expect(screen.getByRole('dialog')).toHaveTextContent('premium')
  expect(get.mock.calls).toEqual([[stats]])
  expect(get).not.toHaveBeenCalledWith(upstream, expect.anything())
})

it('does not present an empty initial report as zero revenue', async () => {
  const data = report()
  data.snapshot = null
  const get = vi
    .spyOn(api, 'get')
    .mockResolvedValueOnce({ data: { success: true, data } })
    .mockResolvedValue({ data: { success: true, data: report() } })
  renderCosts()
  await advance()
  expect(screen.getByText('Preparing the first cost report…')).toBeVisible()
  expect(screen.queryByRole('region', { name: 'Profit' })).toBeNull()
  await advance(10_000)
  expect(value('Profit').getByText(formatQuota(1_500_000))).toBeVisible()
  expect(get.mock.calls).toEqual([[stats], [stats]])
})

it('keeps a whole snapshot on a read failure and uses estimates only for failed upstream charges', async () => {
  const get = vi
    .spyOn(api, 'get')
    .mockResolvedValueOnce({ data: { success: true, data: report() } })
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({
      data: { success: true, data: report(4_000_000, true) },
    })
    .mockResolvedValue({ data: { success: true, data: report(4_000_000) } })
  renderCosts()
  await advance()
  await advance(300_000)
  expect(value('Profit').getByText(formatQuota(1_500_000))).toBeVisible()
  expect(screen.getByText(/Showing the last saved report/)).toBeVisible()
  await advance(60_000)
  expect(value('Profit').getByText(formatQuota(2_000_000))).toBeVisible()
  expect(screen.getByText('Includes estimates')).toBeVisible()
  await advance(60_000)
  expect(value('Profit').getByText(formatQuota(3_500_000))).toBeVisible()
  expect(screen.queryByText('Includes estimates')).toBeNull()
  expect(get.mock.calls.every(([url]) => url === stats)).toBe(true)
})

it('uses Beijing dates and reacts to interface language changes including aliases and invalid locale fallback', async () => {
  const prior = i18next.language
  const { result, unmount } = renderHook(() => useCostFormat())
  const instant = Date.UTC(2027, 0, 1, 16, 0, 0) / 1000
  try {
    for (const [lang, locale] of [
      ['zhCN', 'zh-CN'],
      ['zhTW', 'zh-TW'],
      ['en', 'en'],
      ['fr', 'fr'],
      ['ru', 'ru'],
      ['ja', 'ja'],
      ['vi', 'vi'],
      ['invalid_locale', undefined],
    ] as const) {
      await act(async () => {
        await i18next.changeLanguage(lang)
      })
      expect(result.current.number(1234.5)).toBe(
        new Intl.NumberFormat(toIntlLocale(locale)).format(1234.5)
      )
      expect(result.current.date(instant, 'today')).toBe(
        new Intl.DateTimeFormat(toIntlLocale(locale), {
          timeZone: 'Asia/Shanghai',
          dateStyle: 'long',
        }).format(instant * 1000)
      )
      expect(result.current.clock(instant)).toBe('00:00:00')
    }
  } finally {
    unmount()
    await i18next.changeLanguage(prior)
  }
})

it('shows the upstream key group and restores its converted rate after clearing the manual override', async () => {
  const data = report()
  data.upstream.channels[0].group_rate = {
    name: 'GPT Pro',
    ratio: 0.5,
    usd_rate: 0.2,
    cost_ratio: 0.1,
  }
  data.groups[0].channels[0].upstream_billing = {
    kind: 'newapi',
    usd_rate: 0.2,
  }
  const manual = {
    ...data,
    settings: { ...data.settings, channel_ratios: { 1: 0.25 } },
  }
  const get = vi
    .spyOn(api, 'get')
    .mockResolvedValueOnce({ data: { success: true, data: manual } })
    .mockResolvedValue({ data: { success: true, data } })
  const put = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  renderCosts()
  await advance()
  fireEvent.click(screen.getByText('By channel'))
  fireEvent.click(
    screen.getByRole('button', { name: 'View details for relay' })
  )
  await advance()
  const dialog = within(screen.getByRole('dialog'))
  expect(dialog.getByText('GPT Pro')).toBeVisible()
  expect(dialog.getByText('0.5×')).toBeVisible()
  expect(dialog.getByText('Manual')).toBeVisible()
  const input = dialog.getByRole('spinbutton', { name: 'Cost ratio of relay' })
  expect(input).toHaveValue(0.25)
  fireEvent.change(input, { target: { value: '' } })
  fireEvent.blur(input)
  await advance()
  expect(put).toHaveBeenCalledWith(
    '/api/channel-cost/channels/1/ratio',
    { ratio: null },
    expect.anything()
  )
  expect(dialog.getByText('Automatic')).toBeVisible()
  expect(dialog.getByText('90%')).toBeVisible()
  expect(within(dialog.getByRole('table')).getByText('75%')).toBeVisible()
  expect(
    dialog.getByRole('spinbutton', { name: 'Cost ratio of relay' })
  ).toHaveAttribute('placeholder', '0.1')
  expect(get.mock.calls).toEqual([[stats], [stats]])
})

it('asks for manual input when no upstream group rate is available without treating the bill as failed', async () => {
  vi.spyOn(api, 'get').mockResolvedValue({
    data: { success: true, data: report() },
  })
  renderCosts()
  await advance()
  fireEvent.click(screen.getByText('By channel'))
  fireEvent.click(
    screen.getByRole('button', { name: 'View details for relay' })
  )
  await advance()
  const dialog = within(screen.getByRole('dialog'))
  expect(
    dialog.getByText('Group rate unavailable. Enter a cost ratio manually.')
  ).toBeVisible()
  expect(dialog.queryByText('Includes estimates')).toBeNull()
  expect(
    dialog.queryByText(
      'Enter a cost ratio to compare expected and actual profit.'
    )
  ).toBeNull()
  expect(
    dialog.getByRole('spinbutton', { name: 'Cost ratio of relay' })
  ).toBeEnabled()
})

it('filters alerting channels and compares measured profit without requesting another bill', async () => {
  const data = report()
  data.settings.channel_ratios = { 1: 0.15 }
  const get = vi
    .spyOn(api, 'get')
    .mockResolvedValue({ data: { success: true, data } })
  renderCosts()
  await advance()
  expect(
    screen.getByText(/Expected 85%, actual 75%, short by 10 pp/)
  ).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'View anomalies' }))
  expect(screen.getByRole('button', { name: 'By channel' })).toHaveAttribute(
    'aria-pressed',
    'true'
  )
  expect(
    screen.getByRole('button', { name: /Anomalies only/ })
  ).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(
    screen.getByRole('button', { name: 'View details for relay' })
  )
  await advance()
  const dialog = within(screen.getByRole('dialog'))
  expect(dialog.getByText('Profit comparison')).toBeVisible()
  expect(dialog.getByText('85%')).toBeVisible()
  expect(
    dialog.getByRole('spinbutton', { name: 'Cost ratio of relay' })
  ).toHaveValue(0.15)
  expect(get.mock.calls).toEqual([[stats]])
})

it('accepts an administrator threshold and clears the alert immediately on readback', async () => {
  const data = report()
  data.settings.channel_ratios = { 1: 0.15 }
  const get = vi
    .spyOn(api, 'get')
    .mockResolvedValueOnce({ data: { success: true, data } })
    .mockResolvedValue({
      data: {
        success: true,
        data: {
          ...data,
          settings: { ...data.settings, margin_alert_points: 10.5 },
        },
      },
    })
  const put = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  renderCosts()
  await advance()
  fireEvent.click(screen.getByRole('button', { name: 'Profit alerts' }))
  await advance()
  const dialog = within(screen.getByRole('dialog'))
  const field = dialog.getByRole('spinbutton')
  fireEvent.change(field, { target: { value: '0' } })
  expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled()
  fireEvent.change(field, { target: { value: '10.5' } })
  fireEvent.click(dialog.getByRole('button', { name: 'Save' }))
  await advance()
  expect(put).toHaveBeenCalledWith(
    '/api/channel-cost/margin-alert',
    { margin_alert_points: 10.5 },
    expect.anything()
  )
  expect(screen.queryByText('View anomalies')).toBeNull()
  expect(get.mock.calls).toEqual([[stats], [stats]])
})

it('stops the pending message when a new snapshot arrives in the same second as the edit', async () => {
  vi.setSystemTime(new Date('2027-01-01T05:00:10.999Z'))
  const before = report()
  const after = report()
  if (!before.snapshot || !after.snapshot) throw new Error('Missing report')
  const second = Math.floor(Date.now() / 1000)
  before.snapshot.finished_at = second - 100
  after.snapshot.started_at = second
  after.snapshot.finished_at = second
  after.settings.channel_ratios = { 1: 0.15 }
  vi.spyOn(api, 'get')
    .mockResolvedValueOnce({ data: { success: true, data: before } })
    .mockResolvedValue({ data: { success: true, data: after } })
  const put = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  renderCosts()
  await advance()
  fireEvent.click(screen.getByText('By channel'))
  fireEvent.click(
    screen.getByRole('button', { name: 'View details for relay' })
  )
  await advance()
  const field = screen.getByRole('spinbutton', { name: 'Cost ratio of relay' })
  fireEvent.change(field, { target: { value: '0.15' } })
  fireEvent.blur(field)
  await advance()
  expect(put).toHaveBeenCalledWith(
    '/api/channel-cost/channels/1/ratio',
    { ratio: 0.15 },
    expect.anything()
  )
  expect(screen.getByText('Profit comparison')).toBeVisible()
  expect(screen.queryByText(/Settings saved. Totals will update/)).toBeNull()
})
