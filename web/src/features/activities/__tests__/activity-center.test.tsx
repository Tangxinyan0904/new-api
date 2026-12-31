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
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { createInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'
import { useAuthStore } from '@/stores/auth-store'

import { Activities } from '..'
import { ActivityCards } from '../components/activity-cards'
import { ActivityRewardTable } from '../components/activity-reward-table'
import { CashbackActivity } from '../components/cashback-activity'
import { activityDateTime, activityStatus, daySeconds } from '../schedule'
import { formatWeeklyTokens, weeklyDateRange } from '../weekly-report'

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  Link: ({ to, ...props }: { to: string }) => <a {...props} href={to} />,
}))

const today = Date.UTC(2026, 11, 14, 16) / 1000
const yesterday = today - daySeconds
const ongoing = {
  enabled: true,
  starts_at: yesterday,
  ends_at: today + daySeconds,
}
const cashback = {
  ...ongoing,
  ends_at: today,
  rate_percent: 6,
  daily_cap_quota: 0,
}
const previousDay = {
  day_start: yesterday,
  usage_quota: 20_000_000,
  rate_basis_points: 500,
  daily_cap_quota: 500_000,
  claimed_at: 0,
  reward_quota: 500_000,
}
const clients: QueryClient[] = []
const transfer = {
  id: 55,
  user_id: 42,
  username: 'test',
  kind: 'transfer',
  status: 'pending',
  wheel_quota: 500_000,
  cashback_quota: 250_000,
  source_id: 4,
  created_at: today,
}

afterEach(() => {
  clients.splice(0).forEach((c) => c.clear())
  vi.restoreAllMocks()
  useAuthStore.getState().auth.reset()
})

function showActivity(page: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  clients.push(client)
  return render(
    <QueryClientProvider client={client}>{page}</QueryClientProvider>
  )
}

it('uses inclusive starts, exclusive ends and UTC+8 dates', () => {
  expect(activityDateTime(today)).toBe('2026-12-15T00:00:00')
  expect(activityStatus(cashback, yesterday - 1)).toBe('upcoming')
  expect(activityStatus(cashback, yesterday)).toBe('active')
  expect(activityStatus(cashback, today)).toBe('ended')
  expect(activityStatus({ ...ongoing, enabled: false }, today)).toBe('paused')
})

it('keeps the Beijing report week and locale-specific token units when switching languages', () => {
  const start = Date.UTC(2026, 11, 27, 16) / 1000
  const end = start + 7 * daySeconds - 1
  for (const [language, expected] of [
    ['zhCN', '1.28 亿'],
    ['zhTW', '1.28 億'],
    ['en', '128.45M'],
    ['fr', '128,45M'],
    ['ru', '128,45M'],
    ['vi', '128,45M'],
    ['ja', '128.45M'],
  ]) {
    expect(formatWeeklyTokens(128_450_000, language)).toBe(expected)
    expect(weeklyDateRange(start, end, language)).toMatch(/2026.+2027/)
  }
  expect(weeklyDateRange(start, end, 'zhCN')).toBe('2026.12.28 – 2027.01.03')
  expect(formatWeeklyTokens(13_420, 'zhCN')).toBe('1.34 万')
  expect(formatWeeklyTokens(13_420, 'zhTW')).toBe('1.34 萬')
  expect(formatWeeklyTokens(1_930_000_000, 'en')).toBe('1.93B')
  expect(formatWeeklyTokens(0, 'invalid_locale')).toBe('0')
  expect(weeklyDateRange(start, end, 'invalid_locale')).toMatch(/2026.+2027/)
})

it('shares only weekly aggregates and the referral link while keeping wallet data private', async () => {
  useAuthStore
    .getState()
    .auth.setUser({ id: 42, username: 'private-person', role: 1 })
  const data: Record<string, unknown> = {
    '/api/user/activities': {
      now: today,
      wheel: { ...ongoing, threshold_usd: 50 },
      cashback,
      invite: { ...ongoing, rate_percent: 5, invitee_cap_quota: 0, period: 3 },
    },
    '/api/user/aff': 'MyCode',
    '/api/user/affiliate/rebate-summary': {
      total_pending_quota: 0,
      require_approval: true,
      recharge_rebate_quota: -10,
      invited_users: [{ id: 2, display_name: 'PrivateFriend' }],
    },
    '/api/user/affiliate/weekly': {
      calls: 12846,
      tokens: 128_000_000,
      model: 'gpt-5.4',
      group: 'Codex-Pro',
      ratio: 0.13,
      official_ratio: 6.7,
      savings_percent: 98.06,
      start_time: yesterday,
      end_time: today,
    },
  }
  const get = vi.spyOn(api, 'get').mockImplementation(async (url) => ({
    data: { success: true, data: data[url] },
  }))
  const i18n = createInstance()
  await i18n.init({ lng: 'en', fallbackLng: false, resources: {} })
  showActivity(
    <I18nextProvider i18n={i18n}>
      <Activities event='invite' />
    </I18nextProvider>
  )
  const poster = await screen.findByRole('img', { name: /Weekly report/ })
  expect(poster).toHaveTextContent('128M')
  expect(poster).toHaveTextContent('Codex-Pro')
  expect(poster).toHaveTextContent('0.13×')
  expect(poster).toHaveTextContent('98.06%')
  expect(poster).toHaveTextContent('稳定！高速！便宜！')
  expect(poster).toHaveTextContent('nikoapi.xyz')
  expect(poster).not.toHaveTextContent(
    /PrivateFriend|private-person|recharge rebates/
  )
  expect(screen.getByText('PrivateFriend')).toBeVisible()
  expect(
    screen.getByText(/A refund left your rebate balance negative/)
  ).toBeVisible()
  expect(screen.getByText(`${window.location.origin}/i/MyCode`)).toBeVisible()
  expect(screen.getByRole('button', { name: 'Save PNG' })).toBeEnabled()
  expect(
    screen.getByRole('button', { name: 'Copy report image' })
  ).toBeEnabled()
  expect(
    get.mock.calls.filter(([url]) => url === '/api/user/affiliate/weekly')
  ).toHaveLength(1)
  await act(() => i18n.changeLanguage('zhCN'))
  expect(poster).toHaveTextContent('1.28 亿')

  // Changing the slogan updates the SVG used for PNG export. It must not
  // change the QR path or turn administrator-supplied text into markup.
  const qr = poster
    .querySelector('path[shape-rendering="crispEdges"]')
    ?.getAttribute('d')
  expect(qr).toBeTruthy()
  const current = data['/api/user/activities'] as Record<string, unknown>
  act(() => {
    clients.at(-1)?.setQueryData(['activity-center', 42], {
      ...current,
      notices: {
        invite: 'Existing notice',
        invite_slogan: '<b>Launch</b>\nSummer campaign',
      },
    })
  })
  await waitFor(() => expect(poster).toHaveTextContent('Summer campaign'))
  expect(poster).toHaveTextContent('<b>Launch</b>')
  expect(poster.querySelector('b')).toBeNull()
  expect(poster).not.toHaveTextContent('nikoapi.xyz')
  expect(screen.getByText(`${window.location.origin}/i/MyCode`)).toBeVisible()
  expect(
    poster
      .querySelector('path[shape-rendering="crispEdges"]')
      ?.getAttribute('d')
  ).toBe(qr)
  expect(
    get.mock.calls.filter(([url]) => url === '/api/user/affiliate/weekly')
  ).toHaveLength(1)
})

it('updates percentage formatting on language changes, including an invalid locale', async () => {
  const i18n = createInstance()
  await i18n.init({ lng: 'en', fallbackLng: false, resources: {} })
  const center = {
    now: today,
    wheel: { ...ongoing, threshold_usd: 50 },
    cashback: { ...cashback, rate_percent: 12.5 },
    invite: { ...ongoing, rate_percent: 6.25, invitee_cap_quota: 0, period: 4 },
  }
  const view = render(
    <I18nextProvider i18n={i18n}>
      <ActivityCards center={center} />
    </I18nextProvider>
  )
  for (const language of [
    'en',
    'zhCN',
    'zhTW',
    'fr',
    'ru',
    'ja',
    'vi',
    'invalid_locale',
  ]) {
    await act(() => i18n.changeLanguage(language))
    const separator = ['fr', 'ru', 'vi'].includes(language) ? ',' : '.'
    if (language === 'invalid_locale') {
      expect(view.container).toHaveTextContent(/12[.,]5%/)
    } else {
      expect(view.container).toHaveTextContent(`12${separator}5%`)
      expect(view.container).toHaveTextContent(`6${separator}25%`)
    }
  }
})

it('only replaces the selected activity rules and keeps the current rate and cap visible', () => {
  const center = {
    now: today,
    wheel: { ...ongoing, threshold_usd: 50 },
    cashback,
    invite: { ...ongoing, rate_percent: 4, invitee_cap_quota: 0, period: 2 },
    notices: {
      cashback:
        '**Claim today**\n<b onclick="bad()">Only once</b><script>bad()</script>[Guide](/docs)',
      wheel: 'Wheel only',
      invite: '   ',
    },
  }
  const view = render(<ActivityCards center={center} event='cashback' />)
  expect(screen.getByText('Claim today').tagName).toBe('STRONG')
  expect(screen.getByText('Only once')).not.toHaveAttribute('onclick')
  expect(view.container.querySelector('script')).toBeNull()
  expect(screen.getByRole('link', { name: 'Guide' })).toHaveAttribute(
    'href',
    '/docs'
  )
  expect(screen.getByText('6% cashback')).toBeVisible()
  expect(screen.getByText(/Daily cap per user/)).toBeVisible()
  expect(screen.queryByText(/Only net wallet charges/)).not.toBeInTheDocument()
  expect(screen.queryByText('Wheel only')).not.toBeInTheDocument()
  view.rerender(<ActivityCards center={center} event='invite' />)
  expect(screen.getByText(/Friends invited before/)).toBeVisible()
  expect(screen.getByText(/Rebate cap per friend/)).toBeVisible()
  view.rerender(<ActivityCards center={center} event='wheel' />)
  expect(screen.getByText('Wheel only')).toBeVisible()
  expect(screen.queryByText('Claim today')).not.toBeInTheDocument()
  view.rerender(
    <ActivityCards center={{ ...center, notices: {} }} event='cashback' />
  )
  expect(
    screen.getByText(/do not roll over and cannot be claimed later/)
  ).toBeVisible()
})

it('renders all schedules and links without fetching individual histories', async () => {
  useAuthStore.getState().auth.setUser({ id: 42, username: 'test', role: 1 })
  const get = vi.spyOn(api, 'get').mockResolvedValue({
    data: {
      success: true,
      data: {
        now: today,
        wheel: { ...ongoing, threshold_usd: 50 },
        cashback,
        invite: {
          ...ongoing,
          rate_percent: 4.5,
          invitee_cap_quota: 0,
          period: 4,
        },
      },
    },
  })
  showActivity(<Activities />)
  await screen.findByText('Usage cashback')
  expect(
    screen.getAllByRole('link').map((el) => el.getAttribute('href'))
  ).toEqual(['/activities/wheel', '/activities/cashback', '/activities/invite'])
  expect(screen.getByText('2026-12-15 00:00:00')).toBeVisible()
  expect(screen.getByText('Ended')).toBeVisible()
  expect(get.mock.calls.map(([url]) => url)).toEqual(['/api/user/activities'])
})

it('requires confirmation of the current credit and keeps pending requests separate from new rewards', async () => {
  useAuthStore.getState().auth.setUser({ id: 42, username: 'test', role: 1 })
  const post = vi.spyOn(api, 'post').mockResolvedValue({
    data: { success: true, data: transfer },
  })
  const get = vi.spyOn(api, 'get').mockImplementation(async (url) => ({
    data: {
      success: true,
      data:
        url === '/api/user/activities'
          ? {
              now: today,
              wheel: { ...ongoing, threshold_usd: 50 },
              cashback,
              invite: {
                ...ongoing,
                rate_percent: 5,
                invitee_cap_quota: 0,
                period: 1,
              },
              rewards: post.mock.calls.length
                ? {
                    wheel_quota: 30,
                    cashback_quota: 0,
                    pending_quota: 750_000,
                    revision: 6,
                  }
                : {
                    wheel_quota: 500_000,
                    cashback_quota: 250_000,
                    pending_quota: 0,
                    revision: 4,
                  },
            }
          : { total: 1, items: [transfer] },
    },
  }))
  showActivity(<Activities />)
  fireEvent.click(
    await screen.findByRole('button', { name: 'Request transfer' })
  )
  expect(post).not.toHaveBeenCalled()
  fireEvent.click(
    await screen.findByRole('button', { name: 'Submit for approval' })
  )
  expect(
    await screen.findByRole('button', { name: 'Awaiting approval' })
  ).toBeDisabled()
  expect(post).toHaveBeenCalledWith(
    '/api/user/activity-rewards/transfer',
    { revision: 4 },
    { singleUseAuthorization: true }
  )
  fireEvent.click(screen.getByRole('button', { name: 'Credit history' }))
  const history = within(await screen.findByRole('dialog'))
  expect(await history.findByText('Pending approval')).toBeVisible()
  expect(history.queryByRole('button', { name: 'Approve' })).toBeNull()
  expect(
    get.mock.calls
      .filter(([url]) => url.includes('activity-rewards'))
      .map(([url]) => url)
  ).toEqual(['/api/user/activity-rewards/history'])
})

it.each([
  ['approve', false, '', 'approved'],
  ['reject', false, '', 'returned'],
  ['reject', true, 'Duplicate', 'voided'],
] as const)(
  'reviews a pending activity transfer as %s (void %s)',
  async (action, voidCredit, reason, status) => {
    useAuthStore.getState().auth.setUser({ id: 1, username: 'admin', role: 10 })
    const post = vi.spyOn(api, 'post').mockResolvedValue({
      data: { success: true, data: { ...transfer, status } },
    })
    const get = vi.spyOn(api, 'get').mockImplementation(async () => ({
      data: {
        success: true,
        data: post.mock.calls.length
          ? { total: 0, items: [] }
          : { total: 1, items: [transfer] },
      },
    }))
    showActivity(<ActivityRewardTable review />)
    const button = action === 'approve' ? 'Approve' : 'Reject'
    fireEvent.click(await screen.findByRole('button', { name: button }))
    expect(get.mock.calls[0]?.[0]).toBe('/api/user/activity-rewards/requests')
    expect(get.mock.calls[0]?.[1]).toMatchObject({
      params: { status: 'pending' },
    })
    const dialog = within(await screen.findByRole('alertdialog'))
    if (action === 'reject') {
      const checkbox = dialog.getByRole('checkbox')
      expect(checkbox).not.toBeChecked()
      if (voidCredit) {
        fireEvent.click(checkbox)
        const input = dialog.getByRole('textbox')
        fireEvent.change(input, { target: { value: '   ' } })
        expect(
          dialog.getByRole('button', { name: 'Reject and void' })
        ).toBeDisabled()
        fireEvent.change(input, { target: { value: '  Duplicate  ' } })
      }
    }
    expect(post).not.toHaveBeenCalled()
    let confirm = 'Approve'
    if (action === 'reject') {
      confirm = voidCredit ? 'Reject and void' : 'Reject and return'
    }
    fireEvent.click(dialog.getByRole('button', { name: confirm }))
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        `/api/user/activity-rewards/requests/55/${action}`,
        action === 'reject' ? { void: voidCredit, reason } : undefined,
        { singleUseAuthorization: true }
      )
    )
    await waitFor(() => expect(screen.queryByText('test')).toBeNull())
  }
)

it('claims the last day after the event ends and uses the server award even when the rate changes', async () => {
  const receipt = { ...previousDay, claimed_at: today + 30 }
  const post = vi
    .spyOn(api, 'post')
    .mockResolvedValue({ data: { success: true, data: receipt } })
  vi.spyOn(api, 'get').mockImplementation(async (url) => ({
    data: {
      success: true,
      data:
        url === '/api/user/cashback'
          ? {
              config: cashback,
              today_start: today,
              history: [post.mock.calls.length ? receipt : previousDay],
            }
          : { id: 42, username: 'test', role: 1 },
    },
  }))
  showActivity(<CashbackActivity userId={42} />)
  const claim = await screen.findByRole('button', { name: 'Claim cashback' })
  expect(screen.getAllByText(/5%/).length).toBeGreaterThan(0)
  fireEvent.click(claim)
  await waitFor(() =>
    expect(post).toHaveBeenCalledWith('/api/user/cashback/claim', {
      day_start: yesterday,
    })
  )
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Claim cashback' })).toBeNull()
  )
  expect(screen.getAllByText('Claimed').length).toBeGreaterThan(0)
})

it('does not offer early, expired or already claimed rewards', async () => {
  vi.spyOn(api, 'get').mockResolvedValue({
    data: {
      success: true,
      data: {
        config: cashback,
        today_start: today,
        history: [
          { ...previousDay, day_start: today },
          { ...previousDay, claimed_at: today + 2 },
          { ...previousDay, day_start: yesterday - daySeconds },
        ],
      },
    },
  })
  showActivity(<CashbackActivity userId={42} />)
  expect(await screen.findByText('Expired')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Claim cashback' })).toBeNull()
})
