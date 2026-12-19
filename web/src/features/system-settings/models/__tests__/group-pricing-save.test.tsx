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
import { QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { expect, test, vi } from 'vitest'

import { api } from '@/lib/api'
import { createAppQueryClient } from '@/lib/query-client'

import { BillingSettings } from '../../billing'
import type { UpdateOptionRequest } from '../../types'

async function renderPricingPage(failOnce?: string) {
  const options: Record<string, string> = {
    GroupRatio: '{"default":1}',
    TopupGroupRatio: '{}',
    UserUsableGroups: '{"default":"Standard"}',
    GroupGroupRatio: '{}',
    AutoGroups: '["default"]',
  }
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  const success = vi.spyOn(toast, 'success')
  const error = vi.spyOn(toast, 'error')
  const reads = vi.spyOn(api, 'get').mockImplementation(async () => ({
    data: {
      success: true,
      data: Object.entries(options).map(([key, value]) => ({ key, value })),
    },
  }))
  const writes = vi.spyOn(api, 'put').mockImplementation(async (_, body) => {
    const update = body as UpdateOptionRequest
    if (update.key === failOnce) {
      failOnce = undefined
      return { data: { success: false, message: 'Top-up rejected' } }
    }
    options[update.key] = String(update.value)
    return { data: { success: true, message: '' } }
  })
  const root = createRootRoute()
  const authenticated = createRoute({
    getParentRoute: () => root,
    id: '_authenticated',
  })
  const route = createRoute({
    getParentRoute: () => authenticated,
    path: 'system-settings/billing/$section',
    component: BillingSettings,
  })
  const router = createRouter({
    routeTree: root.addChildren([authenticated.addChildren([route])]),
    history: createMemoryHistory({
      initialEntries: ['/system-settings/billing/group-pricing'],
    }),
  })
  const user = userEvent.setup()
  render(
    <QueryClientProvider client={createAppQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
  const save = await screen.findByRole('button', {
    name: 'Save group settings',
  })
  return { user, save, reads, writes, success, error }
}

test('saving a new pricing group refreshes settings and reports success only once', async () => {
  const { user, save, reads, writes, success } = await renderPricingPage()
  await user.click(screen.getByRole('button', { name: 'Add group' }))
  fireEvent.change(screen.getByDisplayValue('group_1'), {
    target: { value: 'GPT官key' },
  })
  fireEvent.change(screen.getAllByRole('spinbutton', { name: 'Ratio' })[0], {
    target: { value: '0.16' },
  })
  fireEvent.change(
    screen.getAllByRole('spinbutton', { name: 'Top-up ratio' })[0],
    {
      target: { value: '1.2' },
    }
  )
  await user.click(screen.getByRole('checkbox', { name: 'Recommend GPT官key' }))
  await user.click(save)

  await waitFor(() => expect(writes).toHaveBeenCalledTimes(4))
  await waitFor(() => expect(save).toBeEnabled())
  expect(success).toHaveBeenCalledTimes(1)
  expect(reads).toHaveBeenCalledTimes(2)
  expect(writes.mock.calls.map(([, data]) => data)).toEqual([
    { key: 'GroupRatio', value: '{"GPT官key":0.16,"default":1}' },
    { key: 'TopupGroupRatio', value: '{"GPT官key":1.2}' },
    { key: 'UserUsableGroups', value: '{"GPT官key":"","default":"Standard"}' },
    { key: 'group_ratio_setting.recommended_groups', value: '["GPT官key"]' },
  ])
  expect(
    screen.getByRole('checkbox', { name: 'Recommend GPT官key' })
  ).toBeChecked()
})

test('JSON overrides and wallet display save in order with one confirmation', async () => {
  const { user, save, writes, success, reads } = await renderPricingPage()
  await user.click(screen.getByRole('button', { name: 'Switch to JSON' }))
  fireEvent.input(
    screen.getByRole('textbox', { name: 'Inter-group overrides' }),
    {
      target: { value: '{"vip":{"default":0.3}}' },
    }
  )
  fireEvent.input(screen.getByRole('textbox', { name: 'Wallet display' }), {
    target: { value: '{"vip":{"default":true}}' },
  })
  await user.click(save)

  await waitFor(() => expect(success).toHaveBeenCalledTimes(1))
  expect(reads).toHaveBeenCalledTimes(2)
  expect(
    writes.mock.calls.map(([, data]) => (data as UpdateOptionRequest).key)
  ).toEqual([
    'GroupGroupRatio',
    'group_ratio_setting.group_group_ratio_wallet_display',
  ])
})

test('saving without changes does not write settings or announce success', async () => {
  const { user, save, writes, success } = await renderPricingPage()
  const info = vi.spyOn(toast, 'info')
  await user.click(save)
  await waitFor(() => expect(info).toHaveBeenCalledWith('No changes to save'))
  expect(success).not.toHaveBeenCalled()
  expect(writes).not.toHaveBeenCalled()
})

test('a later failed update shows only an error and leaves the edited group available for retry', async () => {
  const { user, save, writes, success, error, reads } =
    await renderPricingPage('TopupGroupRatio')
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Ratio' }), {
    target: { value: '0.3' },
  })
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Top-up ratio' }), {
    target: { value: '1.2' },
  })
  await user.click(save)

  await waitFor(() => expect(error).toHaveBeenCalledTimes(1))
  expect(error).toHaveBeenCalledWith('Top-up rejected')
  expect(success).not.toHaveBeenCalled()
  expect(reads).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('spinbutton', { name: 'Ratio' })).toHaveValue(0.3)
  expect(screen.getByRole('spinbutton', { name: 'Top-up ratio' })).toHaveValue(
    1.2
  )
  await user.click(save)
  await waitFor(() => expect(success).toHaveBeenCalledTimes(1))
  expect(
    writes.mock.calls.map(([, data]) => (data as UpdateOptionRequest).key)
  ).toEqual(['GroupRatio', 'TopupGroupRatio', 'TopupGroupRatio'])
  expect(screen.getByRole('spinbutton', { name: 'Ratio' })).toHaveValue(0.3)
  expect(screen.getByRole('spinbutton', { name: 'Top-up ratio' })).toHaveValue(
    1.2
  )
})
