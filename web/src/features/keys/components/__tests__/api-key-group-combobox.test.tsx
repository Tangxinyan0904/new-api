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
  render as renderComponent,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactElement } from 'react'
import { afterEach, describe, expect, test, vi } from 'vitest'

let shouldReduceMotion = false
const reducedMotionMediaQuery = window.matchMedia('(prefers-reduced-motion)')
Object.defineProperty(reducedMotionMediaQuery, 'matches', {
  configurable: true,
  get: () => shouldReduceMotion,
})
Object.defineProperty(window, 'matchMedia', {
  configurable: true,
  value: () => reducedMotionMediaQuery,
})

function setReducedMotion(value: boolean) {
  shouldReduceMotion = value
  reducedMotionMediaQuery.dispatchEvent(new Event('change'))
}

const { useState } = await import('react')
const { createInstance } = await import('i18next')
const { I18nextProvider, initReactI18next } = await import('react-i18next')
const { ApiKeyGroupCombobox } = await import('../api-key-group-combobox')
const { api } = await import('@/lib/api')
const { useAuthStore } = await import('@/stores/auth-store')

const i18n = createInstance()
await i18n.use(initReactI18next).init({
  lng: 'en',
  resources: {
    en: {
      translation: {
        Auto: 'Auto',
        Ratio: 'Ratio',
        'Search...': 'Search...',
        'No group found.': 'No group found.',
        'Select a group': 'Select a group',
      },
    },
  },
})

const options = [
  {
    value: 'auto',
    label: 'auto',
    desc: 'Global automatic routing',
    ratio: '自动',
  },
  { value: 'default', label: 'default', desc: 'User group', ratio: 1 },
  { value: 'vip', label: 'vip', desc: 'Priority group', ratio: 3 },
]

function render(element: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity } },
  })
  return renderComponent(
    <QueryClientProvider client={client}>{element}</QueryClientProvider>
  )
}

afterEach(() => {
  vi.restoreAllMocks()
  useAuthStore.getState().auth.setUser(null)
})

function Harness(props: { initialValue: string; compact?: boolean }) {
  const [value, setValue] = useState(props.initialValue)

  return (
    <I18nextProvider i18n={i18n}>
      <ApiKeyGroupCombobox
        options={options}
        value={value}
        onValueChange={setValue}
        compact={props.compact}
      />
      <output data-testid='selected-group'>{value}</output>
    </I18nextProvider>
  )
}

function getTrigger(): HTMLButtonElement {
  return screen.getByRole('combobox')
}

function getCommandItem(label: string): HTMLElement {
  const item = [
    ...document.querySelectorAll<HTMLElement>('[data-slot="command-item"]'),
  ].find((candidate) => candidate.textContent?.includes(label))
  if (!item) {
    throw new Error(`Expected command item containing "${label}"`)
  }
  return item
}

test('fetches once on opening and matches the displayed statistics to routing names across both pickers', async () => {
  const user = userEvent.setup()
  useAuthStore
    .getState()
    .auth.setUser({ id: 12, group: 'partners', username: 'member', role: 1 })
  const readings = {
    group: 'vip',
    status: 'degraded',
    success_rate: 86.47,
    display_first_token_ms: 420,
    cache_enabled: true,
    cache_display_rate: 94.6,
    timeline: [null, 0, 50, 75, 90, 100, 100, 90, 95, 100, 100, 100],
  }
  const get = vi.spyOn(api, 'get').mockResolvedValue({
    data: {
      success: true,
      data: {
        window_start: 1786838400,
        bucket_seconds: 300,
        items: [
          readings,
          {
            ...readings,
            group: 'default',
            status: 'unknown',
            success_rate: null,
            cache_display_rate: null,
            display_first_token_ms: null,
            timeline: [],
          },
          { ...readings, group: 'auto', status: 'failed', success_rate: 0 },
        ],
      },
    },
  })
  render(
    <>
      <Harness initialValue='vip' compact />
      <Harness initialValue='default' />
    </>
  )
  const [compact, drawer] = screen.getAllByRole('combobox')
  expect(get).not.toHaveBeenCalled()
  await user.click(compact)
  const row = within(
    await screen.findByRole('option', { name: /vip.*Degraded/ })
  )
  expect(get.mock.calls.map(([url]) => url)).toEqual([
    '/api/user/self/groups/status',
  ])
  expect(row.getByText('86.47%')).toBeVisible()
  expect(row.getByText('0.42s')).toBeVisible()
  expect(row.getByText('94.6%')).toBeVisible()
  expect(row.getByText('3x')).toBeVisible()
  expect(
    row.getByRole('img', { name: 'Success rate in the last hour' }).children
  ).toHaveLength(12)
  expect(row.getByTitle(/· 0%$/)).toBeInTheDocument()
  expect(screen.getByRole('option', { name: /default/ })).toHaveTextContent(
    'No calls'
  )
  expect(screen.getByRole('option', { name: /^auto/ })).not.toHaveTextContent(
    /Success rate|Failed|No calls/
  )
  expect(screen.getByRole('listbox')).not.toHaveTextContent(
    /Priority group|User group|Global automatic routing/
  )
  await user.keyboard('{Escape}')
  await user.click(drawer)
  expect(await screen.findByText('86.47%')).toBeVisible()
  expect(get).toHaveBeenCalledTimes(1)
  await user.type(screen.getByPlaceholderText('Search...'), 'priority')
  expect(screen.getAllByRole('option')).toHaveLength(1)
  await user.keyboard('{Enter}')
  expect(drawer).toHaveTextContent('vip')
  expect(drawer).not.toHaveTextContent('Priority group')
})

test('distinguishes zero, unavailable samples and disabled statistics without showing unmonitored groups as idle', async () => {
  const user = userEvent.setup()
  useAuthStore
    .getState()
    .auth.setUser({ id: 12, group: 'partners', username: 'member', role: 1 })
  vi.spyOn(api, 'get').mockResolvedValue({
    data: {
      success: true,
      data: {
        window_start: 1786838400,
        bucket_seconds: 300,
        items: [
          {
            group: 'vip',
            status: 'operational',
            success_rate: 100,
            display_first_token_ms: 0,
            cache_enabled: true,
            cache_display_rate: 0,
            timeline: [],
          },
          {
            group: 'default',
            status: 'failed',
            success_rate: 0,
            display_first_token_ms: null,
            cache_enabled: false,
            cache_display_rate: null,
            timeline: [],
          },
        ],
      },
    },
  })
  render(
    <I18nextProvider i18n={i18n}>
      <ApiKeyGroupCombobox
        value='unmonitored'
        options={[...options, { value: 'unmonitored', label: 'Unpublished' }]}
        onValueChange={vi.fn()}
      />
    </I18nextProvider>
  )
  await user.click(getTrigger())
  const vip = within(
    await screen.findByRole('option', { name: /vip.*Operational/ })
  )
  expect(vip.getByText('0s')).toBeVisible()
  expect(vip.getByText('0%')).toBeVisible()
  const failed = within(screen.getByRole('option', { name: /default.*Failed/ }))
  expect(failed.getByText('0%')).toBeVisible()
  expect(failed.getByText('—')).toBeVisible()
  expect(failed.queryByText('Cache')).toBeNull()
  expect(
    screen.getByRole('option', { name: /Unpublished/ })
  ).not.toHaveTextContent(/No calls|Success rate/)
})

test('keeps search and selection available after a status request fails', async () => {
  const user = userEvent.setup()
  useAuthStore
    .getState()
    .auth.setUser({ id: 15, group: 'other', username: 'member', role: 1 })
  const get = vi.spyOn(api, 'get').mockRejectedValue(new Error('Offline'))
  render(<Harness initialValue='default' />)
  const trigger = getTrigger()
  await user.click(trigger)
  await waitFor(() => expect(get).toHaveBeenCalledTimes(1))
  await user.click(screen.getByRole('option', { name: /vip/ }))
  expect(trigger).toHaveTextContent('vip')
  expect(trigger).toHaveAttribute('aria-expanded', 'false')
})

test('pins Auto and shows matching families in price order while keyboard search still selects the real group', async () => {
  const user = userEvent.setup()
  const onSelect = vi.fn()
  render(
    <I18nextProvider i18n={i18n}>
      <ApiKeyGroupCombobox
        value='gpt-free'
        onValueChange={onSelect}
        options={[
          { value: 'misc', label: 'Other route', ratio: 0 },
          { value: 'GPT-pro', label: 'Premium route', ratio: 5 },
          { value: 'Claude-main', label: 'Main route', ratio: 7 },
          {
            value: 'gpt-free',
            label: 'Free route',
            ratio: 0,
            originalRatio: 2,
          },
          { value: 'auto', label: 'Automatic route', ratio: 'auto' },
        ]}
      />
    </I18nextProvider>
  )

  const trigger = getTrigger()
  expect(within(trigger).getByText('2x', { selector: 'del' })).toBeVisible()
  expect(within(trigger).getByText('0x')).toBeVisible()
  expect(within(trigger).getByText('Special ratios')).toBeVisible()
  await user.click(trigger)
  const list = screen.getByRole('listbox')
  for (const category of ['GPT', 'Claude', 'Chinese models and others']) {
    expect(within(list).getByRole('group', { name: category })).toBeVisible()
  }
  const rows = within(list).getAllByRole('option')
  expect(rows.map((row) => row.getAttribute('data-value'))).toEqual([
    'auto',
    'gpt-free',
    'GPT-pro',
    'Claude-main',
    'misc',
  ])
  expect(
    within(within(list).getByRole('option', { name: /Free route/ })).getByText(
      '2x',
      { selector: 'del' }
    )
  ).toBeVisible()
  expect(
    within(
      within(list).getByRole('option', { name: /Other route/ })
    ).queryByText('Special ratios')
  ).toBeNull()
  const input = screen.getByPlaceholderText('Search...')
  await user.type(input, 'gpt')
  expect(within(list).getAllByRole('group')).toHaveLength(1)
  expect(within(list).getByRole('group', { name: 'GPT' })).toBeVisible()
  await user.keyboard('{End}{Enter}')
  expect(onSelect).toHaveBeenCalledWith('GPT-pro')
})

test('selecting a category replaces the previous one and combines with search and restores all groups when the filter is cleared or reopened', async () => {
  const user = userEvent.setup()
  const onSelect = vi.fn()
  render(
    <I18nextProvider i18n={i18n}>
      <ApiKeyGroupCombobox
        value='auto'
        onValueChange={onSelect}
        options={[
          { value: 'auto', label: 'Automatic route' },
          { value: 'codex', label: 'Coding route' },
          { value: 'claude', label: 'Writing route' },
          { value: 'gemini-pro', label: 'Vision route' },
          { value: 'deepseek', label: 'Reasoning route' },
        ]}
      />
    </I18nextProvider>
  )
  const trigger = getTrigger()
  await user.click(trigger)
  const filters = within(
    screen.getByRole('radiogroup', { name: 'Filter by group category' })
  ).getAllByRole('radio')
  expect(filters).toHaveLength(5)
  expect(screen.getByRole('radio', { name: 'All' })).toBeChecked()
  await waitFor(() => {
    for (const [index, name] of [
      'GPT',
      'Claude',
      'Gemini',
      'Chinese models and others',
    ].entries()) {
      const filter = filters[index + 1]
      expect(filter).toHaveAccessibleName(name)
      expect(filter).not.toBeChecked()
      expect(
        filter.closest('label')?.querySelector('[aria-hidden="true"] svg')
      ).toBeVisible()
    }
  })

  const gpt = screen.getByRole('radio', { name: 'GPT' })
  const gemini = screen.getByRole('radio', { name: 'Gemini' })
  await user.click(gpt)
  expect(gpt).toBeChecked()
  expect(screen.getByRole('option', { name: /Coding route/ })).toBeVisible()
  await user.keyboard('{ArrowRight}{Enter}')
  expect(screen.getByRole('radio', { name: 'Claude' })).toBeChecked()
  expect(screen.getByRole('option', { name: /Writing route/ })).toBeVisible()
  expect(onSelect).not.toHaveBeenCalled()
  await user.click(gemini)
  expect(gpt).not.toBeChecked()
  expect(gemini).toBeChecked()
  expect(screen.getAllByRole('option')).toHaveLength(1)
  expect(screen.queryByRole('option', { name: /Coding route/ })).toBeNull()
  expect(screen.getByRole('option', { name: /Vision route/ })).toBeVisible()

  const search = screen.getByPlaceholderText('Search...')
  await user.type(search, 'writing')
  expect(screen.queryByRole('option')).toBeNull()
  expect(screen.getByText('No group found.')).toBeVisible()
  await user.click(screen.getByRole('radio', { name: 'All' }))
  expect(screen.getByRole('option', { name: /Writing route/ })).toBeVisible()
  await user.clear(search)
  expect(screen.getAllByRole('option')).toHaveLength(5)
  await user.click(gpt)
  await user.keyboard('{Escape}')
  expect(trigger).toHaveAttribute('aria-expanded', 'false')
  expect(onSelect).not.toHaveBeenCalled()
  await user.click(trigger)
  expect(screen.getByRole('radio', { name: 'GPT' })).not.toBeChecked()
  expect(screen.getAllByRole('option')).toHaveLength(5)
})

describe('API key group combobox Auto effect', () => {
  test('uses the compact table capsules in the selected group and dropdown options', () => {
    setReducedMotion(false)
    render(<Harness initialValue='auto' />)

    const trigger = getTrigger()
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(trigger).toHaveAttribute('data-auto-group-effect', 'trigger')
    expect(trigger).not.toHaveClass('bg-linear-to-r', 'overflow-hidden')
    expect(trigger).toHaveClass('overflow-visible')

    const triggerFlowBorder = trigger.querySelector<HTMLElement>(
      '[data-auto-group-flow-border]'
    )
    expect(triggerFlowBorder).toHaveAttribute('aria-hidden', 'true')
    expect(triggerFlowBorder).toHaveClass(
      'pointer-events-none',
      'auto-group-flow-border'
    )

    const triggerRatio = within(trigger)
      .getByText('Auto')
      .closest('[data-slot="badge"]')
    expect(triggerRatio).toHaveTextContent('Auto')
    expect(triggerRatio).not.toHaveTextContent('Ratio')
    expect(triggerRatio).not.toHaveTextContent('x')
    expect(trigger).not.toHaveTextContent('自动')
    expect(triggerRatio).toHaveClass(
      'relative',
      'overflow-visible',
      'rounded-md',
      'h-5',
      'min-w-12'
    )
    expect(
      triggerRatio?.querySelector('[data-auto-group-flow-border]')
    ).toHaveClass('auto-group-flow-border-subtle')

    fireEvent.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')

    const autoOption = getCommandItem('auto')
    expect(autoOption).toHaveAttribute('data-auto-group-effect', 'option')
    expect(autoOption).toHaveAttribute('aria-selected', 'true')
    expect(autoOption).not.toHaveClass('bg-linear-to-r')
    expect(autoOption).toHaveClass('overflow-visible')
    expect(
      autoOption.querySelector('[data-auto-group-flow-border]')
    ).toBeInTheDocument()
    const optionRatio = within(autoOption)
      .getByText('Auto')
      .closest('[data-slot="badge"]')
    expect(optionRatio).toHaveTextContent('Auto')
    expect(optionRatio).not.toHaveTextContent('Ratio')
    expect(
      optionRatio?.querySelector('[data-auto-group-flow-border]')
    ).toHaveClass('auto-group-flow-border-subtle')

    const defaultOption = getCommandItem('default')
    expect(defaultOption).not.toHaveAttribute('data-auto-group-effect')
    expect(defaultOption.querySelector('[data-auto-group-flow-border]')).toBe(
      null
    )
    const defaultRatio = within(defaultOption)
      .getByText('1x')
      .closest('[data-slot="badge"]')
    expect(defaultRatio).toHaveClass(
      'h-5',
      'min-w-12',
      'rounded-full',
      'tabular-nums',
      'border-muted-foreground/30'
    )
    expect(defaultRatio).not.toHaveTextContent('Ratio')
    expect(
      defaultOption.querySelector('[data-auto-group-effect="ratio"]')
    ).toBe(null)
  })

  test('keeps search and selection behavior while leaving normal groups unstyled', async () => {
    setReducedMotion(false)
    const { container } = render(<Harness initialValue='auto' />)

    const trigger = getTrigger()
    fireEvent.click(trigger)

    fireEvent.input(screen.getByPlaceholderText('Search...'), {
      target: { value: 'vip' },
    })

    const visibleOptions = [
      ...document.querySelectorAll<HTMLElement>('[data-slot="command-item"]'),
    ]
    expect(
      visibleOptions.some((option) => option.textContent?.includes('auto'))
    ).toBe(false)
    const vipOption = getCommandItem('vip')
    fireEvent.click(vipOption)

    expect(within(container).getByTestId('selected-group')).toHaveTextContent(
      'vip'
    )
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(trigger).not.toHaveAttribute('data-auto-group-effect')
    expect(trigger.querySelector('[data-auto-group-flow-border]')).toBe(null)
  })

  test('preserves the static Auto treatment but omits moving layers for reduced motion', async () => {
    setReducedMotion(true)
    render(<Harness initialValue='auto' />)

    const trigger = getTrigger()
    expect(trigger).toHaveAttribute('data-auto-group-effect', 'trigger')
    expect(trigger.querySelector('[data-auto-group-flow-border]')).toBe(null)
    expect(within(trigger).getByText('Auto')).toBeInTheDocument()

    fireEvent.click(trigger)
    const autoOption = getCommandItem('auto')
    expect(autoOption).toHaveAttribute('data-auto-group-effect', 'option')
    expect(autoOption.querySelector('[data-auto-group-flow-border]')).toBe(null)
    expect(within(autoOption).getByText('Auto')).toBeInTheDocument()
    setReducedMotion(false)
  })

  test('uses the dedicated API key action treatment for the compact group trigger', () => {
    render(<Harness initialValue='default' compact />)

    const trigger = getTrigger()
    expect(trigger.className).not.toMatch(/#[0-9a-f]{3,8}/i)
    expect(trigger).toHaveClass(
      'border-api-key-action',
      'bg-api-key-action-surface',
      'text-api-key-action'
    )
  })
})
