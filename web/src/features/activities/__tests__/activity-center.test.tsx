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
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'
import { useAuthStore } from '@/stores/auth-store'

import { Activities } from '..'
import { ActivityCards } from '../components/activity-cards'
import { CashbackActivity } from '../components/cashback-activity'
import { activityDateTime, activityStatus, daySeconds } from '../schedule'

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
