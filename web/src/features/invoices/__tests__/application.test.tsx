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

import { ApplicationForm } from '../application-form'
import { invoiceCents } from '../form'

function application(available = 3505, minimum = 0, shortfall = 0) {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <ApplicationForm
        summary={{
          available_cents: available,
          minimum_recharge_cents: minimum,
          recharge_shortfall_cents: shortfall,
          paid_cents: 3505,
          consumed_cents: available,
          manual_cents: 0,
          adjustment_cents: 0,
          reserved_cents: 0,
          issued_cents: 0,
        }}
      />
    </QueryClientProvider>
  )
}
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
it('applies for the full available amount in cents with the chosen date and supporting files', async () => {
  const user = userEvent.setup()
  const post = vi
    .spyOn(api, 'post')
    .mockResolvedValue({ data: { success: true } })
  application()
  await user.click(screen.getByRole('button', { name: 'Use full amount' }))
  expect(screen.getByLabelText('Invoice amount (CNY)')).toHaveValue('35.05')
  fireEvent.change(screen.getByLabelText('Requested issue date'), {
    target: { value: '2030-02-01' },
  })
  await user.type(
    screen.getByLabelText('Contact method'),
    'finance@example.test'
  )
  const file = new File(['x'], 'billing.png', { type: 'image/png' })
  await user.upload(screen.getByLabelText('Supporting images'), file)
  await user.click(screen.getByRole('button', { name: 'Submit application' }))
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
  const [path, body] = post.mock.calls[0]
  expect(path).toBe('/api/invoice/self')
  expect(Object.fromEntries((body as FormData).entries())).toMatchObject({
    amount_cents: '3505',
    contact: 'finance@example.test',
    expected_date: '2030-02-01',
    details: '',
  })
  expect((body as FormData).getAll('files')).toEqual([file])
})
it('keeps an above-balance application on the form without submitting', async () => {
  const user = userEvent.setup()
  const post = vi.spyOn(api, 'post')
  application()
  await user.type(screen.getByLabelText('Invoice amount (CNY)'), '35.06')
  await user.click(screen.getByRole('button', { name: 'Submit application' }))
  expect(
    await screen.findByText(
      'Enter an amount within the available invoice balance.'
    )
  ).toBeInTheDocument()
  expect(post).not.toHaveBeenCalled()
})
it('shows the threshold and missing amount and blocks an otherwise funded application', () => {
  application(3505, 4000, 495)
  expect(
    screen.getByText(/40.00.*in total eligible top-ups/)
  ).toBeInTheDocument()
  expect(screen.getByRole('status')).toHaveTextContent('4.95')
  expect(
    screen.getByRole('button', { name: 'Submit application' })
  ).toBeDisabled()
})
it('allows an application when lifetime top-ups meet the minimum and remaining allowance is smaller', () => {
  application(100, 3505, 0)
  expect(
    screen.getByRole('button', { name: 'Submit application' })
  ).toBeEnabled()
  expect(screen.queryByRole('status')).not.toBeInTheDocument()
})
it('shows no invoiceable spending when a fully funded user has not consumed any quota', () => {
  application(0, 3505)
  const allowance = screen.getByRole('region', { name: 'Available to invoice' })
  expect(within(allowance).getByText('Total consumption (CNY)')).toBeVisible()
  expect(within(allowance).queryByText('¥35.05')).toBeNull()
  const eligibility = screen.getByRole('region', { name: 'Top-up eligibility' })
  expect(within(eligibility).getByText('¥35.05')).toBeVisible()
  expect(screen.queryByRole('status')).toBeNull()
  expect(
    screen.getByRole('button', { name: 'Submit application' })
  ).toBeDisabled()
})
it.each([
  ['1.01', 101],
  ['0.01', 1],
  ['-0.04', -4],
  ['0.001', Number.NaN],
  ['1e8', Number.NaN],
  ['90071992547409.92', Number.NaN],
])('parses %s as exact cents', (input, cents) => {
  expect(invoiceCents(String(input))).toBe(cents)
})
