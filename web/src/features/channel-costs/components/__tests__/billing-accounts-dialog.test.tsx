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
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import { channelCostQueryKeys } from '../../api'
import type { ApiResponse, SharedBillingAccount } from '../../types'
import { BillingAccountsDialog } from '../billing-accounts-dialog'

function renderAccounts(accounts: SharedBillingAccount[]) {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  })
  client.setQueryData(channelCostQueryKeys.accounts, accounts)
  return render(
    <QueryClientProvider client={client}>
      <BillingAccountsDialog
        groups={[]}
        availableChannels={[{ id: 7, name: 'Ungrouped' }]}
        initialId=''
        onClose={vi.fn()}
        save={async (req: Promise<ApiResponse>) => (await req).success}
      />
    </QueryClientProvider>
  )
}

it('creates the first account with no channels assigned and offers ungrouped channels', async () => {
  const request = vi
    .spyOn(api, 'post')
    .mockResolvedValue({ data: { success: true } })
  const user = userEvent.setup()
  renderAccounts([])
  await user.click(screen.getByRole('button', { name: 'Add billing account' }))
  await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Overseas')
  await user.type(
    screen.getByRole('textbox', { name: 'Billing panel URL' }),
    'https://panel.example'
  )
  await user.type(screen.getByRole('textbox', { name: 'Username' }), 'tester')
  await user.type(
    screen.getByLabelText('Password', { exact: true }),
    'fixture-password'
  )
  await user.click(screen.getByRole('combobox', { name: 'Channels' }))
  expect(
    await screen.findByRole('option', { name: /Ungrouped/ })
  ).toBeInTheDocument()
  await user.keyboard('{Escape}')
  await user.click(screen.getByRole('button', { name: 'Save' }))
  expect(request).toHaveBeenCalledWith(
    '/api/channel-cost/accounts',
    expect.objectContaining({ channel_ids: [], kind: 'newapi', usd_rate: 1 }),
    expect.anything()
  )
})

it('only deletes the displayed account version after confirmation', async () => {
  const remove = vi
    .spyOn(api, 'delete')
    .mockResolvedValue({ data: { success: true } })
  renderAccounts([
    {
      id: 'demo',
      kind: 'newapi',
      panel_url: 'https://panel.example',
      name: 'Demo account',
      channel_ids: [7],
      usd_rate: 1,
      version: 9,
    },
  ])
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Delete Demo account' }))
  await user.click(
    within(screen.getByRole('alertdialog')).getByRole('button', {
      name: 'Cancel',
    })
  )
  expect(remove).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Delete Demo account' }))
  await user.click(
    within(screen.getByRole('alertdialog')).getByRole('button', {
      name: 'Delete',
    })
  )
  expect(remove).toHaveBeenCalledWith(
    '/api/channel-cost/accounts/demo',
    expect.objectContaining({ data: { version: 9 } })
  )
})
