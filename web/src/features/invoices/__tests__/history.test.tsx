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
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import type { Invoice } from '../api'
import { InvoiceHistory } from '../history'
import { Invoices } from '../index'
import { AdjustmentDialog } from '../staff-actions'

const issued: Invoice = {
  id: 13,
  user_id: 32,
  amount_cents: 999,
  fee_cents: 52,
  accepted_agreement: 'Original agreement',
  status: 'issued',
  expected_date: '2030-02-01',
  created_at: 1730000000,
  updated_at: 1730001000,
  details: 'ACME',
  note: 'Verified',
  contact: 'finance@example.test',
  attachments: [{ id: 93, name: 'original.pdf', kind: 'receipt' }],
}
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
it('filters staff applications and opens the matching details without showing actions to read-only staff', async () => {
  const user = userEvent.setup()
  const get = vi.spyOn(api, 'get').mockImplementation(async (path) => ({
    data: {
      success: true,
      data: {
        items: path.includes('status=issued') ? [issued] : [],
        total: path.includes('status=issued') ? 1 : 0,
      },
    },
  }))
  render(
    <QueryClientProvider client={new QueryClient()}>
      <InvoiceHistory audience='admin' canWrite={false} />
    </QueryClientProvider>
  )
  await user.selectOptions(screen.getByLabelText('Status'), 'issued')
  await user.click(await screen.findByRole('button', { name: 'View details' }))
  expect(get).toHaveBeenCalledWith(
    '/api/invoice/admin?p=1&page_size=10&status=issued'
  )
  const dialog = screen.getByRole('dialog')
  expect(within(dialog).getByText('finance@example.test')).toBeInTheDocument()
  expect(
    within(dialog).getByRole('button', { name: 'original.pdf' })
  ).toBeInTheDocument()
  expect(within(dialog).queryByRole('button', { name: 'Save' })).toBeNull()
  expect(within(dialog).getByText('¥0.52')).toBeInTheDocument()
  const show = within(dialog).getByRole('button', {
    name: 'Agreement accepted at submission',
  })
  expect(show).toHaveAttribute('aria-expanded', 'false')
  await user.click(show)
  expect(show).toHaveAttribute('aria-expanded', 'true')
  expect(within(dialog).getByText('Original agreement')).toBeVisible()
})
it('applies a negative historical correction to the selected user in cents and reloads their adjustment history', async () => {
  const user = userEvent.setup()
  const post = vi
    .spyOn(api, 'post')
    .mockResolvedValue({ data: { success: true } })
  const get = vi.spyOn(api, 'get').mockImplementation(async (path: string) => ({
    data: {
      success: true,
      data: path.startsWith('/api/invoice/admin/summary')
        ? {
            available_cents: 4744,
            consumed_cents: 6000,
            paid_cents: 7000,
            manual_cents: 0,
            adjustment_cents: -5,
            reserved_cents: 50,
            issued_cents: 1201,
            minimum_recharge_cents: 0,
            recharge_shortfall_cents: 0,
          }
        : { items: [], total: 0 },
    },
  }))
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AdjustmentDialog canWrite />
    </QueryClientProvider>
  )
  await user.click(screen.getByRole('button', { name: 'Invoice adjustments' }))
  const dialog = screen.getByRole('dialog')
  await user.type(within(dialog).getByLabelText('User ID'), '42')
  await user.type(
    within(dialog).getByLabelText('Adjustment amount (CNY)'),
    '-0.05'
  )
  await user.type(within(dialog).getByLabelText('Reason'), 'Prior refund')
  await user.click(
    within(dialog).getByRole('button', { name: 'Save adjustment' })
  )
  await waitFor(() =>
    expect(post).toHaveBeenCalledWith('/api/invoice/admin/adjustments', {
      user_id: 42,
      amount_cents: -5,
      note: 'Prior refund',
    })
  )
  await waitFor(() =>
    expect(get).toHaveBeenCalledWith(
      '/api/invoice/admin/adjustments?user_id=42&p=1&page_size=10'
    )
  )
  const allowance = await within(dialog).findByRole('region', {
    name: 'Available to invoice',
  })
  expect(within(allowance).getByText('Total consumption (CNY)')).toBeVisible()
  expect(within(allowance).getByText('¥60.00')).toBeVisible()
  expect(within(allowance).getByText('¥47.44')).toBeVisible()
})

it('refreshes both the history and available amount after staff release a reservation', async () => {
  let available = 8800
  vi.spyOn(api, 'get').mockImplementation(async (path) => ({
    data: {
      success: true,
      data: path.endsWith('/summary')
        ? {
            available_cents: available,
            paid_cents: 12000,
            consumed_cents: 10000,
            minimum_recharge_cents: 0,
            recharge_shortfall_cents: 0,
            manual_cents: 0,
            adjustment_cents: 0,
            reserved_cents: 10000 - available,
            issued_cents: 0,
          }
        : { items: [], total: 0 },
    },
  }))
  const user = userEvent.setup()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Invoices />
    </QueryClientProvider>
  )
  expect(await screen.findByText('¥88.00')).toBeInTheDocument()
  available = 9999
  await user.click(screen.getByRole('button', { name: 'Refresh' }))
  expect(await screen.findByText('¥99.99')).toBeInTheDocument()
})

it('labels the original fee as refunded on a rejected invoice', async () => {
  vi.spyOn(api, 'get').mockResolvedValue({
    data: {
      success: true,
      data: {
        items: [{ ...issued, status: 'rejected', attachments: [] }],
        total: 1,
      },
    },
  })
  const user = userEvent.setup()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <InvoiceHistory audience='self' />
    </QueryClientProvider>
  )
  await user.click(await screen.findByRole('button', { name: 'View details' }))
  const details = within(screen.getByRole('dialog'))
  expect(details.getByText('Invoice fee refunded')).toBeVisible()
  expect(details.getByText('¥0.52')).toBeVisible()
})
