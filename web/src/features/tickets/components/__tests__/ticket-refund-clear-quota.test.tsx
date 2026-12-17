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
import { afterEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'
import { formatLogQuota } from '@/lib/format'

import { TicketRefundClearQuota } from '../ticket-refund-clear-quota'

const preview = {
  quota: 2_500_000,
  rebate_balance: -100_000,
  activity_quota: 50_000,
  inviter_rebate_reversal: 125_000,
  pending_reduction: 100_000,
  cancel_pending_transfer: true,
}

function renderClear(
  quota: number,
  response: { success: boolean; message_key?: string }
) {
  const post = vi.spyOn(api, 'post').mockResolvedValue({ data: response })
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <TicketRefundClearQuota
        ticketId={7}
        ownerName='alice'
        preview={{ ...preview, quota }}
      />
    </QueryClientProvider>
  )
  return post
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('TicketRefundClearQuota', () => {
  it('clears the balance only after the confirmation is accepted', async () => {
    const user = userEvent.setup()
    const post = renderClear(2_500_000, { success: true })

    await user.click(screen.getByRole('button', { name: 'Clear balance' }))
    const dialog = screen.getByRole('alertdialog')
    expect(dialog).toHaveTextContent('Clear the balance of alice?')
    expect(dialog).toHaveTextContent(formatLogQuota(2_500_000))
    expect(dialog).toHaveTextContent(
      formatLogQuota(preview.inviter_rebate_reversal)
    )
    expect(dialog).toHaveTextContent(formatLogQuota(preview.pending_reduction))
    expect(dialog).toHaveTextContent(/wallet balance will not change/)
    expect(dialog).toHaveTextContent(/pending transfer will be cancelled/)
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      /Do not issue a full refund/
    )
    expect(post).not.toHaveBeenCalled()

    await user.click(
      within(dialog).getByRole('button', { name: 'Clear balance' })
    )
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(post).toHaveBeenCalledWith(
      '/api/ticket/admin/7/refund/clear-quota',
      preview,
      expect.anything()
    )
  })

  it('keeps the confirmation open when clearing fails', async () => {
    const user = userEvent.setup()
    const post = renderClear(2_500_000, { success: false })

    await user.click(screen.getByRole('button', { name: 'Clear balance' }))
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Clear balance',
      })
    )

    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
  })

  it('requires a new confirmation when the displayed balances have changed', async () => {
    const user = userEvent.setup()
    const post = renderClear(preview.quota, {
      success: false,
      message_key:
        'The refund balances changed. Review the updated amounts before confirming.',
    })
    await user.click(screen.getByRole('button', { name: 'Clear balance' }))
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Clear balance',
      })
    )
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(post).toHaveBeenCalledTimes(1)
  })

  it.each([0, -50])(
    'is disabled when the owner has a balance of %i',
    (quota) => {
      renderClear(quota, { success: true })

      expect(
        screen.getByRole('button', { name: 'Clear balance' })
      ).toBeDisabled()
    }
  )
})
