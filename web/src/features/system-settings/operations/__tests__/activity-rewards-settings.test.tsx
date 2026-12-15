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
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'
import { parseQuotaFromDollars } from '@/lib/format'
import {
  DEFAULT_CURRENCY_CONFIG,
  useSystemConfigStore,
} from '@/stores/system-config-store'

import { AffiliateSettingsSection } from '../../billing/affiliate-settings-section'
import { UsageCashbackSettingsSection } from '../usage-cashback-settings-section'

vi.mock('../../components/form-navigation-guard', () => ({
  FormNavigationGuard: () => null,
}))

afterEach(() => vi.restoreAllMocks())

it('saves a CNY daily cap in wallet units and treats zero as unlimited', async () => {
  const previous = useSystemConfigStore.getState().config.currency
  useSystemConfigStore.getState().setConfig({
    currency: {
      ...DEFAULT_CURRENCY_CONFIG,
      quotaDisplayType: 'CNY',
      usdExchangeRate: 7,
      quotaPerUnit: 500000,
    },
  })
  try {
    const { put, form } = renderRewards('cashback')
    const cap = screen.getByLabelText('Daily cap per user (CNY)')
    fireEvent.change(cap, { target: { value: '35' } })
    fireEvent.submit(form)
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1))
    const option = put.mock.calls[0][1] as { value: string }
    expect(JSON.parse(option.value).daily_cap_quota).toBe(2500000)
    fireEvent.change(cap, { target: { value: '0' } })
    fireEvent.submit(form)
    await waitFor(() => expect(put).toHaveBeenCalledTimes(2))
    expect(
      JSON.parse((put.mock.calls[1][1] as { value: string }).value)
        .daily_cap_quota
    ).toBe(0)
  } finally {
    useSystemConfigStore.getState().setConfig({ currency: previous })
  }
})

function renderRewards(event: 'cashback' | 'invite') {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  })
  const put = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  const { container } = render(
    <QueryClientProvider client={client}>
      {event === 'cashback' ? (
        <UsageCashbackSettingsSection
          value={JSON.stringify({
            enabled: false,
            starts_at: 0,
            ends_at: 0,
            rate_percent: 0,
            daily_cap_quota: 0,
          })}
        />
      ) : (
        <AffiliateSettingsSection
          defaultValues={{
            rebate_enabled: true,
            rebate_rate_percent: 5,
            starts_at: 0,
            ends_at: 0,
            period: 3,
            cap_amount: '10',
            daily_request_limit: 1,
            min_transfer_quota: 1,
            require_approval: true,
            forfeit_on_reject: false,
            quota_for_inviter: 0,
            quota_for_invitee: 0,
          }}
        />
      )}
    </QueryClientProvider>
  )
  return { put, form: container.querySelector('form') as HTMLFormElement }
}

it('requires a positive enabled rate and saves a per-user daily cap in quota units', async () => {
  const { put, form } = renderRewards('cashback')
  const user = userEvent.setup()
  await user.click(
    screen.getByRole('switch', { name: 'Enable usage cashback' })
  )
  fireEvent.submit(form)
  expect(
    await screen.findByText(
      'Set a cashback rate above 0% and up to 100% with at most two decimal places.'
    )
  ).toBeVisible()
  expect(put).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('Cashback rate (%)'), {
    target: { value: '2.55' },
  })
  fireEvent.change(screen.getByLabelText(/Daily cap per user/), {
    target: { value: '5' },
  })
  fireEvent.submit(form)
  await waitFor(() => expect(put).toHaveBeenCalledTimes(1))
  const option = put.mock.calls[0][1] as { key: string; value: string }
  expect(option.key).toBe('activity_usage_cashback')
  expect(JSON.parse(option.value)).toEqual({
    enabled: true,
    starts_at: 0,
    ends_at: 0,
    rate_percent: 2.55,
    daily_cap_quota: parseQuotaFromDollars(5),
  })
})

it('only asks the server for a new invitation period after explicit confirmation', async () => {
  const { put, form } = renderRewards('invite')
  const user = userEvent.setup()
  fireEvent.change(screen.getByLabelText(/Rebate cap per friend/), {
    target: { value: '8' },
  })
  fireEvent.submit(form)
  await waitFor(() => expect(put).toHaveBeenCalledTimes(1))
  expect(put.mock.calls[0][1]).toMatchObject({
    period: 3,
    invitee_cap_quota: parseQuotaFromDollars(8),
    start_new_period: false,
  })
  const reset = screen.getByRole('button', { name: 'Start a new period' })
  await user.click(reset)
  const dialog = await screen.findByRole('alertdialog')
  expect(put).toHaveBeenCalledTimes(1)
  await user.click(
    within(dialog).getByRole('button', { name: 'Start a new period' })
  )
  await waitFor(() => expect(put).toHaveBeenCalledTimes(2))
  expect(put.mock.calls[1][1]).toMatchObject({
    period: 3,
    invitee_cap_quota: parseQuotaFromDollars(8),
    start_new_period: true,
  })
})
