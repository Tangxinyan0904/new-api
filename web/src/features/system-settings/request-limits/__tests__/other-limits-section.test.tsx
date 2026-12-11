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
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import i18next from 'i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'
import { Route as SecurityRoute } from '@/routes/_authenticated/system-settings/security/$section'

import { getSecuritySectionNavItems } from '../../security/section-registry'
import { OtherLimitsSection } from '../other-limits-section'

function renderSection(minimumRecharge = '250.50') {
  const put = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  })
  const { container } = render(
    <QueryClientProvider client={client}>
      <OtherLimitsSection
        defaultValues={{
          ticket_setting: { daily_limit: 3 },
          token_setting: { max_user_tokens: 1000 },
          invoice_setting: { minimum_recharge_cny: minimumRecharge },
        }}
      />
    </QueryClientProvider>
  )
  const form = container.querySelector('form') as HTMLFormElement
  return {
    put,
    form,
    input: screen.getByLabelText('Tickets per user in 24 hours'),
  }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('Other limits', () => {
  it('saves 0 to turn the daily limit off', async () => {
    const user = userEvent.setup()
    const { put, form, input } = renderSection()

    await user.clear(input)
    await user.type(input, '0')
    fireEvent.submit(form)

    await waitFor(() =>
      expect(put).toHaveBeenCalledWith('/api/option/', {
        key: 'ticket_setting.daily_limit',
        value: 0,
      })
    )
  })

  it('rejects a negative limit', async () => {
    const { put, form, input } = renderSection()

    fireEvent.change(input, { target: { value: '-2' } })
    fireEvent.submit(form)

    await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'))
    expect(put).not.toHaveBeenCalled()
  })
})

it('saves changed limits under their original option keys and preserves decimal cents', async () => {
  const { put, form } = renderSection()
  fireEvent.change(screen.getByLabelText('Maximum tokens per user'), {
    target: { value: '7' },
  })
  fireEvent.change(
    screen.getByLabelText('Minimum cumulative recharge for invoices (CNY)'),
    { target: { value: '90071992547409.91' } }
  )
  fireEvent.submit(form)
  await waitFor(() => expect(put).toHaveBeenCalledTimes(2))
  expect(put).toHaveBeenCalledWith('/api/option/', {
    key: 'token_setting.max_user_tokens',
    value: 7,
  })
  expect(put).toHaveBeenCalledWith('/api/option/', {
    key: 'invoice_setting.minimum_recharge_cny',
    value: '90071992547409.91',
  })
})
it('can disable an existing invoice threshold without changing other limits', async () => {
  const { put, form } = renderSection()
  const input = screen.getByLabelText(
    'Minimum cumulative recharge for invoices (CNY)'
  )
  expect(input).toHaveDisplayValue('250.50')
  fireEvent.change(input, { target: { value: '0' } })
  fireEvent.submit(form)
  await waitFor(() =>
    expect(put).toHaveBeenCalledWith('/api/option/', {
      key: 'invoice_setting.minimum_recharge_cny',
      value: '0',
    })
  )
  expect(put).toHaveBeenCalledTimes(1)
})
it.each(['-1', '1.001', '90071992547409.92', ''])(
  'rejects an invalid invoice threshold %s without saving',
  async (value) => {
    const { put, form } = renderSection()
    const input = screen.getByLabelText(
      'Minimum cumulative recharge for invoices (CNY)'
    )
    fireEvent.change(input, { target: { value } })
    fireEvent.submit(form)
    await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'))
    expect(put).not.toHaveBeenCalled()
  }
)
it('offers one other-limits navigation entry', () => {
  const menus = getSecuritySectionNavItems(i18next.t).map((item) => item.url)
  expect(menus).toContain('/system-settings/security/other-limits')
  expect(menus).not.toContain('/system-settings/security/token-limits')
  expect(menus).not.toContain('/system-settings/security/ticket-limits')
})
it.each(['token-limits', 'ticket-limits'])(
  'redirects the old %s URL to other limits',
  async (section) => {
    const root = createRootRoute()
    const security = createRoute({
      getParentRoute: () => root,
      path: '/system-settings/security/$section',
      beforeLoad: SecurityRoute.options.beforeLoad as (ctx: {
        params: { section: string }
      }) => void,
    })
    const router = createRouter({
      routeTree: root.addChildren([security]),
      history: createMemoryHistory({
        initialEntries: [`/system-settings/security/${section}`],
      }),
    })

    render(<RouterProvider router={router} />)
    await act(() => router.load())
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        '/system-settings/security/other-limits'
      )
    )
  }
)
