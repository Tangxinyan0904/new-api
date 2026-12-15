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

import { ActivityWheelSettingsSection } from '../activity-wheel-settings-section'

function renderSettings(prizes: { amount_usd: number; weight: number }[] = []) {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  })
  const put = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  const { container } = render(
    <QueryClientProvider client={client}>
      <ActivityWheelSettingsSection
        value={JSON.stringify({ enabled: false, prizes })}
      />
    </QueryClientProvider>
  )
  return { put, form: container.querySelector('form') as HTMLFormElement }
}

afterEach(() => vi.restoreAllMocks())

it('rejects an inverted window and saves Beijing dates as absolute timestamps', async () => {
  const { put, form } = renderSettings()
  const start = screen.getByLabelText('Activity starts (UTC+8)')
  const end = screen.getByLabelText('Activity ends (UTC+8)')
  fireEvent.change(start, { target: { value: '2026-12-10T08:00' } })
  fireEvent.change(end, { target: { value: '2026-12-10T07:59' } })
  fireEvent.submit(form)
  expect(
    await screen.findByText(
      'The activity end time must be later than its start time.'
    )
  ).toBeVisible()
  expect(put).not.toHaveBeenCalled()
  fireEvent.change(end, { target: { value: '2026-12-11T08:00' } })
  fireEvent.submit(form)
  await waitFor(() => expect(put).toHaveBeenCalledTimes(1))
  const saved = JSON.parse((put.mock.calls[0][1] as { value: string }).value)
  expect(saved.starts_at).toBe(Date.UTC(2026, 11, 10) / 1000)
  expect(saved.ends_at).toBe(Date.UTC(2026, 11, 11) / 1000)
})

it('saves the complete enabled pool with its weights, including a zero-dollar prize', async () => {
  const user = userEvent.setup()
  const { put, form } = renderSettings([{ amount_usd: 0.5, weight: 3 }])
  await user.click(screen.getByRole('button', { name: 'Add prize' }))
  await user.click(screen.getByRole('switch', { name: 'Enable prize wheel' }))
  expect(
    within(screen.getByRole('group', { name: 'Prize 1' })).getByText('75%')
  ).toBeVisible()
  expect(
    within(screen.getByRole('group', { name: 'Prize 2' })).getByText('25%')
  ).toBeVisible()
  fireEvent.submit(form)
  await waitFor(() => expect(put).toHaveBeenCalledTimes(1))
  const [, option] = put.mock.calls[0] as [
    string,
    { key: string; value: string },
  ]
  expect(option.key).toBe('activity_wheel')
  expect(JSON.parse(option.value)).toEqual({
    enabled: true,
    prizes: [
      { amount_usd: 0.5, weight: 3 },
      { amount_usd: 0, weight: 1 },
    ],
  })
})

it('blocks an empty enabled pool and rejects fractional weights or excessive dollar precision', async () => {
  const { put, form } = renderSettings()
  const user = userEvent.setup()
  await user.click(screen.getByRole('switch', { name: 'Enable prize wheel' }))
  fireEvent.submit(form)
  expect(
    await screen.findByText(
      'Configure up to 32 prizes and add at least one before enabling the wheel.'
    )
  ).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Add prize' }))
  const amount = screen.getByRole('spinbutton', { name: 'Prize amount (USD)' })
  const weight = screen.getByRole('spinbutton', { name: 'Weight' })
  fireEvent.change(weight, { target: { value: '2.5' } })
  fireEvent.change(amount, { target: { value: '0.0000001' } })
  fireEvent.submit(form)
  await waitFor(() => expect(weight).toHaveAttribute('aria-invalid', 'true'))
  expect(amount).toHaveAttribute('aria-invalid', 'true')
  expect(put).not.toHaveBeenCalled()
})
