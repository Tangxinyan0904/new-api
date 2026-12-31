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
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import type { Invoice } from '../api'
import { StaffReview } from '../staff-actions'

const invoice: Invoice = {
  id: 3,
  user_id: 2,
  contact: 'abc',
  details: 'Billing',
  amount_cents: 1500,
  fee_cents: 125,
  note: '',
  created_at: 0,
  updated_at: 0,
  expected_date: '2030-03-01',
  status: 'pending',
  attachments: [],
}
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
function review() {
  const onDone = vi.fn()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <StaffReview invoice={invoice} onDone={onDone} />
    </QueryClientProvider>
  )
  return onDone
}
it('requires a receipt to issue an invoice and submits the chosen PDF to the staff endpoint', async () => {
  const user = userEvent.setup()
  const post = vi
    .spyOn(api, 'post')
    .mockResolvedValue({ data: { success: true } })
  const done = review()
  await user.selectOptions(screen.getByLabelText('Update status'), 'issued')
  await user.click(screen.getByRole('button', { name: 'Save' }))
  expect(post).not.toHaveBeenCalled()
  const f = new File(['%PDF-1.5'], 'receipt.pdf', { type: 'application/pdf' })
  await user.upload(screen.getByLabelText('Issued invoice'), f)
  await user.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(done).toHaveBeenCalledOnce())
  const [path, data] = post.mock.calls[0]
  expect(path).toBe('/api/invoice/admin/3/status')
  expect((data as FormData).get('receipt')).toEqual(f)
  expect((data as FormData).get('status')).toBe('issued')
})
it('requires a rejection reason and does not claim completion for a rejected server update', async () => {
  const user = userEvent.setup()
  const post = vi
    .spyOn(api, 'post')
    .mockResolvedValue({ data: { success: false, message: 'Conflict' } })
  const done = review()
  expect(screen.queryByRole('status')).toBeNull()
  await user.selectOptions(screen.getByLabelText('Update status'), 'rejected')
  expect(screen.getByRole('status')).toHaveTextContent('¥1.25')
  await user.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Enter a reason for rejection.'
  )
  expect(post).not.toHaveBeenCalled()
  await user.type(screen.getByLabelText('Review note'), 'Missing tax ID')
  await user.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(post).toHaveBeenCalledOnce())
  expect(done).not.toHaveBeenCalled()
})
