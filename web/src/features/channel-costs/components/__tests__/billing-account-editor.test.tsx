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
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import type { SharedBillingAccount } from '../../types'
import { BillingAccountEditor } from '../billing-account-editor'

const account: SharedBillingAccount = {
  id: 'demo',
  version: 1,
  name: 'Demo',
  kind: 'newapi',
  panel_url: 'https://panel.example',
  usd_rate: 1,
  channel_ids: [1],
}
const other: SharedBillingAccount = {
  ...account,
  id: 'other',
  name: 'Other',
  channel_ids: [3],
}
const channels = [
  { id: 1, name: 'Main' },
  { id: 2, name: 'Mirror' },
  { id: 3, name: 'Reserved' },
]

describe('shared billing account editing', () => {
  it('saves another channel under the same account without resending credentials and can select a channel linked to another account', async () => {
    const user = userEvent.setup(),
      save = vi.fn().mockResolvedValue(true)
    render(
      <BillingAccountEditor
        account={account}
        accounts={[account, other]}
        channels={channels}
        onBack={vi.fn()}
        onSave={save}
      />
    )
    const chooser = screen.getByRole('combobox', { name: 'Channels' })
    await user.click(chooser)
    expect(
      await screen.findByRole('option', { name: /Reserved/ })
    ).toBeInTheDocument()
    await user.type(chooser, 'Reserved')
    await user.click(await screen.findByRole('option', { name: /Reserved/ }))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        channel_ids: [1, 3],
        username: '',
        password: '',
        panel_url: account.panel_url,
      })
    )
  })
  it('requires new credentials on a new panel and does not close the form after a rejected save', async () => {
    const user = userEvent.setup(),
      save = vi.fn().mockResolvedValue(false),
      back = vi.fn()
    render(
      <BillingAccountEditor
        account={account}
        accounts={[account]}
        channels={channels}
        onBack={back}
        onSave={save}
      />
    )
    const panel = screen.getByRole('textbox', { name: 'Billing panel URL' })
    await user.clear(panel)
    await user.type(panel, 'https://other.example')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(save).not.toHaveBeenCalled()
    await user.type(
      screen.getByRole('textbox', { name: 'Username' }),
      'operator'
    )
    await user.type(
      screen.getByLabelText('Password', { exact: true }),
      'temporary'
    )
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(save).toHaveBeenCalledOnce()
    expect(
      within(screen.getByRole('dialog')).getByRole('textbox', {
        name: 'Billing panel URL',
      })
    ).toHaveValue('https://other.example')
    expect(back).not.toHaveBeenCalled()
  })
})
