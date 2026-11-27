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
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import { SettingsPageProvider } from '../../components/settings-page-context'
import { OrderLimitSection } from '../order-limit-section'

function renderSection(raw = '') {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  })
  const put = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  const actions = document.createElement('div')
  const { container } = render(
    <QueryClientProvider client={client}>
      <SettingsPageProvider actionsContainer={actions}>
        <OrderLimitSection raw={raw} />
      </SettingsPageProvider>
    </QueryClientProvider>
  )
  container.append(actions)
  return put
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('defaults to five orders in ten minutes and saves edited limits and the switch in one write', async () => {
  const user = userEvent.setup()
  const put = renderSection()
  const enabled = screen.getByRole('switch', { name: 'Enable order limits' })
  const windowField = screen.getByRole('spinbutton', {
    name: 'Rolling window (minutes)',
  })
  const count = screen.getByRole('spinbutton', {
    name: 'Maximum orders per account',
  })
  expect(enabled).not.toBeChecked()
  expect(windowField).toHaveValue(10)
  expect(count).toHaveValue(5)
  await user.click(enabled)
  fireEvent.change(windowField, { target: { value: '1440' } })
  fireEvent.change(count, { target: { value: '1000' } })
  await user.click(screen.getByRole('button', { name: 'Save Changes' }))
  await waitFor(() => expect(put).toHaveBeenCalledTimes(1))
  expect(put).toHaveBeenCalledWith('/api/option/', {
    key: 'order_limit',
    value: JSON.stringify({
      enabled: true,
      window_minutes: 1440,
      max_orders: 1000,
    }),
  })
})

it('loads a saved policy and disables it without resetting its limits', async () => {
  const user = userEvent.setup()
  const put = renderSection(
    '{"enabled":true,"window_minutes":1,"max_orders":1}'
  )
  const enabled = screen.getByRole('switch', { name: 'Enable order limits' })
  expect(enabled).toBeChecked()
  await user.click(enabled)
  await user.click(screen.getByRole('button', { name: 'Save Changes' }))
  await waitFor(() =>
    expect(put).toHaveBeenCalledWith('/api/option/', {
      key: 'order_limit',
      value: JSON.stringify({
        enabled: false,
        window_minutes: 1,
        max_orders: 1,
      }),
    })
  )
})

it.each([
  ['Rolling window (minutes)', '0'],
  ['Rolling window (minutes)', '1441'],
  ['Maximum orders per account', ''],
  ['Maximum orders per account', '1001'],
  ['Maximum orders per account', '1.5'],
])('blocks invalid %s value %s', async (label, value) => {
  const user = userEvent.setup()
  const put = renderSection()
  const field = screen.getByRole('spinbutton', { name: label })
  fireEvent.change(field, { target: { value } })
  await user.click(screen.getByRole('button', { name: 'Save Changes' }))
  await waitFor(() => expect(field).toHaveAttribute('aria-invalid', 'true'))
  expect(put).not.toHaveBeenCalled()
})
