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
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createInstance } from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'
import { priceRecordKey, readPriceRecord } from '@/stores/price-notice-store'
import {
  DEFAULT_CURRENCY_CONFIG,
  useSystemConfigStore,
} from '@/stores/system-config-store'

import PriceNotice from '../components/price-notice'

const i18n = createInstance()
await i18n
  .use(initReactI18next)
  .init({ lng: 'en', resources: { en: { translation: {} } }, initAsync: false })
const clients: QueryClient[] = []
const previousTag = `W/"${'a'.repeat(64)}"`
const latestTag = `W/"${'b'.repeat(64)}"`

function response(id: number, changed = false) {
  return {
    status: 200,
    headers: { etag: changed ? latestTag : previousTag },
    data: {
      viewer_id: id,
      success: true,
      group_ratio: { 'codex-Pro': changed ? 0.2 : 0.1, VIP: 0.5 },
      data: [
        {
          model_name: 'gpt-test',
          quota_type: 0,
          model_ratio: changed ? 1 : 2,
          completion_ratio: 2,
          enable_groups: ['codex-Pro', 'VIP'],
          description: 'not a price',
        },
      ],
    },
  }
}
async function visit(userId: number, pricing = true) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  })
  clients.push(client)
  client.setQueryData(['status'], {
    HeaderNavModules: JSON.stringify({ pricing: { enabled: pricing } }),
  })
  const root = createRootRoute({
    component: () => <PriceNotice userId={userId} />,
  })
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  await router.load()
  const view = render(
    <QueryClientProvider client={client}>
      <I18nextProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nextProvider>
    </QueryClientProvider>
  )
  return { ...view, client }
}

beforeEach(() => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  localStorage.clear()
  useSystemConfigStore.getState().setConfig({
    currency: { ...DEFAULT_CURRENCY_CONFIG, quotaDisplayType: 'USD' },
  })
  vi.spyOn(api, 'get').mockResolvedValue(response(7))
})
afterEach(() => {
  cleanup()
  clients.forEach((client) => client.clear())
  clients.length = 0
  vi.restoreAllMocks()
  localStorage.clear()
  useSystemConfigStore
    .getState()
    .setConfig({ currency: { ...DEFAULT_CURRENCY_CONFIG } })
})

it('compares returning prices once, filters by direction and acknowledges only on dismissal', async () => {
  const user = userEvent.setup()
  const first = await visit(7)
  await waitFor(() => expect(readPriceRecord(7)?.tag).toBe(previousTag))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(localStorage.getItem(priceRecordKey(7))).not.toContain('not a price')
  first.unmount()
  vi.mocked(api.get).mockResolvedValue(response(7, true))
  const second = await visit(7)
  const modal = await screen.findByRole('dialog', { name: 'Price changes' })
  const view = within(modal)
  expect(vi.mocked(api.get).mock.calls.at(-1)?.[1]?.headers).toMatchObject({
    'If-None-Match': previousTag,
  })
  expect(view.getByText('codex-Pro')).toBeVisible()
  expect(view.getByText('0.1×', { selector: 'del' })).toBeVisible()
  expect(view.getByText('0.2×')).toBeVisible()
  expect(view.getByText('gpt-test')).toBeVisible()
  expect(view.getByText('VIP')).toBeVisible()
  expect(view.getByText('$4', { selector: 'del' })).toBeVisible()
  expect(view.getByText('$1', { selector: 'strong' })).toBeVisible()
  expect(view.getByRole('link', { name: 'Model Square' })).toHaveAttribute(
    'href',
    '/pricing'
  )
  expect(readPriceRecord(7)?.tag).toBe(previousTag)
  await user.click(view.getByRole('button', { name: /Increases/ }))
  expect(view.queryByText('gpt-test')).toBeNull()
  expect(view.getByText('codex-Pro')).toBeVisible()
  await user.click(view.getByRole('button', { name: /Decreases/ }))
  expect(view.queryByText('codex-Pro')).toBeNull()
  expect(view.getByText('gpt-test')).toBeVisible()
  await user.click(view.getByRole('button', { name: 'I understand' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(readPriceRecord(7)?.tag).toBe(latestTag)
  second.unmount()
  vi.mocked(api.get).mockResolvedValue({ status: 304, data: null })
  const third = await visit(7)
  await waitFor(() => expect(third.client.isFetching()).toBe(0))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(readPriceRecord(7)?.tag).toBe(latestTag)
})
it('does not lose an unread update when a tab closes and does not mix accounts', async () => {
  const first = await visit(7)
  await waitFor(() => expect(readPriceRecord(7)).toBeDefined())
  first.unmount()
  vi.mocked(api.get).mockResolvedValue(response(7, true))
  const unread = await visit(7)
  await screen.findByRole('dialog')
  unread.unmount()
  vi.mocked(api.get).mockResolvedValue(response(8, true))
  const other = await visit(8)
  await waitFor(() => expect(readPriceRecord(8)?.tag).toBe(latestTag))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(readPriceRecord(7)?.tag).toBe(previousTag)
  other.unmount()
  vi.mocked(api.get).mockResolvedValue(response(7, true))
  await visit(7)
  await screen.findByRole('dialog')
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(readPriceRecord(7)?.tag).toBe(latestTag)
})
it('does not fetch when pricing is disabled, and preserves the old record on errors and viewer mismatch', async () => {
  const disabled = await visit(7, false)
  expect(api.get).not.toHaveBeenCalled()
  disabled.unmount()
  const first = await visit(7)
  await waitFor(() => expect(readPriceRecord(7)).toBeDefined())
  first.unmount()
  const original = localStorage.getItem(priceRecordKey(7))
  for (const reply of [
    response(8, true),
    { status: 200, data: { success: false } },
    { status: 200, data: { viewer_id: 7, success: true, data: [{}] } },
  ]) {
    vi.mocked(api.get).mockResolvedValue(reply)
    const run = await visit(7)
    await waitFor(() => expect(run.client.isFetching()).toBe(0))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(localStorage.getItem(priceRecordKey(7))).toBe(original)
    run.unmount()
  }
})
it('recovers from corrupt storage, then closes a stale notice acknowledged in another tab', async () => {
  const key = priceRecordKey(7)
  localStorage.setItem(key, '{broken')
  const first = await visit(7)
  await waitFor(() => expect(readPriceRecord(7)?.tag).toBe(previousTag))
  first.unmount()
  vi.mocked(api.get).mockResolvedValue(response(7, true))
  await visit(7)
  await screen.findByRole('dialog')
  const updated = JSON.stringify({
    ...readPriceRecord(7),
    tag: latestTag,
    recordedAt: Date.now() + 1000,
  })
  localStorage.setItem(key, updated)
  act(() =>
    window.dispatchEvent(
      new StorageEvent('storage', { key, newValue: updated })
    )
  )
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

it('keeps a usable baseline when a proxy rewrites or drops the price tag', async () => {
  const first = response(7)
  first.headers.etag = 'unrelated-tag'
  vi.mocked(api.get).mockResolvedValue(first)
  const run = await visit(7)
  await waitFor(() => expect(readPriceRecord(7)?.snapshot.groups.VIP).toBe(0.5))
  expect(readPriceRecord(7)?.tag).toBeUndefined()
  run.unmount()
  vi.mocked(api.get).mockResolvedValue(response(7, true))
  await visit(7)
  expect(await screen.findByRole('dialog')).toBeVisible()
})
it('checks a restored page and lets users search beyond the first batch without changing the acknowledgement', async () => {
  const user = userEvent.setup()
  await visit(7)
  await waitFor(() => expect(readPriceRecord(7)).toBeDefined())
  const batch = response(7, true)
  batch.data.group_ratio = {
    ...batch.data.group_ratio,
    ...Object.fromEntries(
      Array.from({ length: 28 }, (_, i) => [`group-${i}`, 2])
    ),
  }
  const baseline = readPriceRecord(7)
  if (!baseline) throw new Error('Missing first visit')
  Object.assign(
    baseline.snapshot.groups,
    Object.fromEntries(Array.from({ length: 28 }, (_, i) => [`group-${i}`, 1]))
  )
  localStorage.setItem(priceRecordKey(7), JSON.stringify(baseline))
  vi.mocked(api.get).mockResolvedValue(batch)
  act(() => {
    window.dispatchEvent(
      new PageTransitionEvent('pageshow', { persisted: true })
    )
  })
  const modal = within(await screen.findByRole('dialog'))
  expect(modal.queryByText('group-27')).toBeNull()
  await user.click(modal.getByRole('button', { name: /Show more/ }))
  expect(modal.getByText('group-20')).toBeVisible()
  const search = modal.getByPlaceholderText('Search models or groups')
  await user.type(search, 'group-27')
  expect(modal.getByText('group-27')).toBeVisible()
  expect(modal.queryByText('group-20')).toBeNull()
  await user.type(search, '-no-match')
  expect(modal.getByText('No matching results')).toBeVisible()
  expect(readPriceRecord(7)?.tag).toBe(previousTag)
})

it('preserves small rates and renders prices in the current site currency as the language changes', async () => {
  const user = userEvent.setup()
  const a = response(7)
  a.data.group_ratio['codex-Pro'] = 0.0025
  vi.mocked(api.get).mockResolvedValue(a)
  const first = await visit(7)
  await waitFor(() => expect(readPriceRecord(7)).toBeDefined())
  first.unmount()
  const b = response(7, true)
  b.data.group_ratio['codex-Pro'] = 0.0035
  vi.mocked(api.get).mockResolvedValue(b)
  await visit(7)
  const dialog = within(await screen.findByRole('dialog'))
  expect(dialog.getByText('0.0025×', { selector: 'del' })).toBeVisible()
  expect(dialog.getByText('0.0035×', { selector: 'strong' })).toBeVisible()
  act(() =>
    useSystemConfigStore.getState().setConfig({
      currency: {
        ...DEFAULT_CURRENCY_CONFIG,
        quotaDisplayType: 'CNY',
        usdExchangeRate: 7,
      },
    })
  )
  expect(dialog.getByText(/^[¥￥]7$/, { selector: 'strong' })).toBeVisible()
  try {
    for (const code of [
      'zhCN',
      'zhTW',
      'en',
      'fr',
      'ja',
      'ru',
      'vi',
      'invalid_locale',
    ]) {
      await act(async () => {
        await i18n.changeLanguage(code)
      })
      expect(
        dialog.getByText(/^0[.,]0025×$/, { selector: 'del' })
      ).toBeVisible()
      expect(
        dialog.getByText(/^0[.,]0035×$/, { selector: 'strong' })
      ).toBeVisible()
    }
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  } finally {
    await i18n.changeLanguage('en')
  }
})
it('does not mark a price change as read when the user clicks behind the dialog', async () => {
  const first = await visit(7)
  await waitFor(() => expect(readPriceRecord(7)).toBeDefined())
  first.unmount()
  vi.mocked(api.get).mockResolvedValue(response(7, true))
  await visit(7)
  const dialog = await screen.findByRole('dialog')
  const backdrop = document.querySelector<HTMLElement>(
    '[data-slot="dialog-overlay"]'
  )
  if (!backdrop) throw new Error('Missing dialog backdrop')
  await userEvent.click(backdrop)
  expect(dialog).toBeVisible()
  expect(readPriceRecord(7)?.tag).toBe(previousTag)
})
