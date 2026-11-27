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

import { UserWheelSpinsControl } from '../user-wheel-spins-control'

afterEach(() => {
  vi.restoreAllMocks()
  sessionStorage.clear()
})

it('reuses the grant ID after a lost response even if the dialog is remounted; a new grant gets a new ID', async () => {
  const post = vi
    .spyOn(api, 'post')
    .mockRejectedValueOnce(new Error('connection reset'))
    .mockResolvedValue({ data: { success: true } })
  const client = new QueryClient()
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  const tree = (
    <QueryClientProvider client={client}>
      <UserWheelSpinsControl
        operatorId={1}
        user={{ id: 72, username: 'recipient' }}
      />
    </QueryClientProvider>
  )
  const view = render(tree)
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Add wheel spins' }))
  const input = screen.getByRole('spinbutton', { name: 'Spins to add' })
  fireEvent.change(input, { target: { value: '1000001' } })
  expect(screen.getByRole('button', { name: 'Confirm' })).toBeDisabled()
  fireEvent.change(input, { target: { value: '3' } })
  await user.click(screen.getByRole('button', { name: 'Confirm' }))
  expect(
    await screen.findByText(
      'Delivery is unconfirmed. Retry to check this spin grant.'
    )
  ).toBeVisible()
  const body = post.mock.calls[0]?.[1] as { amount: number; request_id: string }
  expect(post).toHaveBeenNthCalledWith(1, '/api/user/72/wheel/spins', {
    amount: 3,
    request_id: expect.stringMatching(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    ),
  })
  view.unmount()
  render(tree)
  await user.click(screen.getByRole('button', { name: 'Add wheel spins' }))
  let dialog = screen.getByRole('dialog', { name: 'Add wheel spins' })
  expect(within(dialog).getByLabelText('Spins to add')).toHaveValue(3)
  await user.click(within(dialog).getByRole('button', { name: 'Confirm' }))
  expect(post).toHaveBeenNthCalledWith(2, '/api/user/72/wheel/spins', body)
  await waitFor(() =>
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['users'] })
  )
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['activity-wheel'] })
  await user.click(screen.getByRole('button', { name: 'Add wheel spins' }))
  dialog = screen.getByRole('dialog', { name: 'Add wheel spins' })
  fireEvent.change(within(dialog).getByLabelText('Spins to add'), {
    target: { value: '3' },
  })
  await user.click(within(dialog).getByRole('button', { name: 'Confirm' }))
  expect(post.mock.calls[2]?.[1]).not.toEqual(body)
})
