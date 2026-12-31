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
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'
import { ROLE } from '@/lib/roles'
import { useAuthStore } from '@/stores/auth-store'

import { InvoiceManagement } from '../index'

const policy = {
  fee_enabled: false,
  fees: {
    lower_cents: 10000,
    upper_cents: 50000,
    first_fee_cents: 0,
    second_fee_cents: 0,
    rate_bps: 0,
  },
  agreement_enabled: false,
  agreement: 'Original terms',
}
function management(role: number, value = JSON.stringify(policy)) {
  useAuthStore.getState().auth.setUser({ role, id: 2, username: 'qa' })
  const get = vi.spyOn(api, 'get').mockImplementation(async (url) => ({
    data: {
      success: true,
      data:
        url === '/api/option/'
          ? [
              { key: 'invoice_setting.application_policy', value },
              {
                key: 'invoice_setting.admin_credit_cny_per_usd',
                value: '6.731',
              },
            ]
          : { items: [], total: 0 },
    },
  }))
  const put = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <InvoiceManagement />
    </QueryClientProvider>
  )
  return { user: userEvent.setup(), get, put }
}
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  useAuthStore.getState().auth.setUser(null)
})
it('hides settings and skips loading system options for ordinary invoice staff', async () => {
  const { get } = management(ROLE.ADMIN)
  await waitFor(() =>
    expect(get).toHaveBeenCalledWith('/api/invoice/admin?p=1&page_size=10')
  )
  expect(screen.queryByRole('button', { name: 'Invoice settings' })).toBeNull()
  expect(get).not.toHaveBeenCalledWith('/api/option/')
})
it('saves both switches, exact cents and the edited agreement in one update', async () => {
  const { user, get, put } = management(ROLE.SUPER_ADMIN)
  expect(get).not.toHaveBeenCalledWith('/api/option/')
  await user.click(screen.getByRole('button', { name: 'Invoice settings' }))
  const panel = within(await screen.findByRole('dialog'))
  const charge = await panel.findByRole('switch', {
    name: 'Charge an invoice fee',
  })
  const accept = panel.getByRole('switch', {
    name: 'Require invoice agreement confirmation',
  })
  expect(charge).not.toBeChecked()
  expect(accept).not.toBeChecked()
  expect(panel.getByText('6.731')).toBeVisible()
  expect(panel.getByLabelText('Invoice agreement')).toHaveValue(
    'Original terms'
  )
  await user.click(charge)
  await user.click(accept)
  for (const [label, value] of [
    ['First threshold (CNY)', '100.25'],
    ['Second threshold (CNY)', '700'],
    ['Fixed fee below the first threshold (CNY)', '2.5'],
    ['Fixed fee between thresholds, inclusive (CNY)', '6'],
    ['Rate above the second threshold (%)', '3.75'],
    ['Invoice agreement', 'New terms\nMore details'],
  ]) {
    fireEvent.change(panel.getByLabelText(label), { target: { value } })
  }
  await user.click(panel.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(put).toHaveBeenCalledOnce())
  expect(put.mock.calls[0][0]).toBe('/api/option/')
  const data = put.mock.calls[0][1] as { key: string; value: string }
  expect(data.key).toBe('invoice_setting.application_policy')
  expect(JSON.parse(data.value)).toEqual({
    fee_enabled: true,
    fees: {
      lower_cents: 10025,
      upper_cents: 70000,
      first_fee_cents: 250,
      second_fee_cents: 600,
      rate_bps: 375,
    },
    agreement_enabled: true,
    agreement: 'New terms\nMore details',
  })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})
it('blocks overlapping thresholds, invalid percentages and blank required agreements', async () => {
  const { user, put } = management(ROLE.SUPER_ADMIN)
  await user.click(screen.getByRole('button', { name: 'Invoice settings' }))
  await user.click(
    await screen.findByRole('switch', {
      name: 'Require invoice agreement confirmation',
    })
  )
  const lower = screen.getByLabelText('First threshold (CNY)')
  const rate = screen.getByLabelText('Rate above the second threshold (%)')
  const agreement = screen.getByLabelText('Invoice agreement')
  fireEvent.change(lower, { target: { value: '500' } })
  fireEvent.change(rate, { target: { value: '100.01' } })
  fireEvent.change(agreement, { target: { value: '  ' } })
  await user.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(lower).toHaveAttribute('aria-invalid', 'true'))
  expect(rate).toHaveAttribute('aria-invalid', 'true')
  expect(agreement).toHaveAttribute('aria-invalid', 'true')
  expect(put).not.toHaveBeenCalled()
})
it('does not overwrite a malformed stored policy with defaults', async () => {
  const { user, put } = management(ROLE.SUPER_ADMIN, '{}')
  await user.click(screen.getByRole('button', { name: 'Invoice settings' }))
  expect(await screen.findByText('Invalid invoice settings')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  expect(put).not.toHaveBeenCalled()
})
