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
import { afterEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import type { ChannelStatusItem } from '../../types'
import { MetricSettingsDialog } from '../metric-settings-dialog'
import { MonitorFormDialog } from '../monitor-form-dialog'

const existing: ChannelStatusItem = {
  id: 17,
  public_name: 'VIP lane',
  name_color: '',
  group: 'vip',
  public_enabled: true,
  status: 'operational',
  success_rate: 100,
  success_count: 1,
  failure_count: 0,
  average_duration_ms: 1000,
  average_first_token_ms: 1800,
  display_first_token_ms: 1800,
  first_token_samples: 3,
  cache_enabled: false,
  cache_hit_rate: null,
  cache_display_rate: null,
  cache_read_tokens: 0,
  cache_input_tokens: 0,
  timeline: [],
}

function renderDialog(monitor: ChannelStatusItem | null, metricsOnly = false) {
  vi.spyOn(api, 'get').mockResolvedValue({
    data: { success: true, data: ['default', 'vip'] },
  })
  const save = vi.fn().mockResolvedValue({ data: { success: true } })
  vi.spyOn(api, 'post').mockImplementation(save)
  vi.spyOn(api, 'put').mockImplementation(save)
  const onOpenChange = vi.fn()
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const dialog = (current: ChannelStatusItem | null) => (
    <QueryClientProvider client={client}>
      {metricsOnly ? (
        <MetricSettingsDialog monitor={current} onOpenChange={onOpenChange} />
      ) : (
        <MonitorFormDialog open monitor={current} onOpenChange={onOpenChange} />
      )}
    </QueryClientProvider>
  )
  const view = render(dialog(monitor))
  return {
    save,
    onOpenChange,
    refresh: (item: ChannelStatusItem | null) => view.rerender(dialog(item)),
  }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('MonitorFormDialog', () => {
  it('fills the display name from the chosen group and creates the monitor', async () => {
    const user = userEvent.setup()
    const { save, onOpenChange } = renderDialog(null)

    await user.click(screen.getByRole('combobox'))
    await user.click(await screen.findByRole('option', { name: 'default' }))
    expect(screen.getByLabelText('Display name')).toHaveValue('default')

    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(save).toHaveBeenCalledWith(
      '/api/channel-monitor/',
      {
        group: 'default',
        public_name: 'default',
        name_color: '',
        public_enabled: true,
        cache_enabled: false,
        cache_compensation: 0,
        cache_display_cap: 100,
        first_token_compensation_ms: 0,
        first_token_floor_ms: 0,
      },
      expect.anything()
    )
  })

  it('updates an existing monitor in place', async () => {
    const user = userEvent.setup()
    const { save, refresh } = renderDialog({
      ...existing,
      cache_compensation: 2.25,
      cache_display_cap: 0,
    })

    const name = screen.getByLabelText('Display name')
    await user.clear(name)
    await user.type(name, 'Premium')
    refresh({
      ...existing,
      cache_compensation: 2.25,
      cache_display_cap: 0,
      success_count: 13,
    })
    await user.click(screen.getByRole('switch', { name: 'Show to users' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        '/api/channel-monitor/17',
        {
          group: 'vip',
          public_name: 'Premium',
          name_color: '',
          public_enabled: false,
          cache_enabled: false,
          cache_compensation: 2.25,
          cache_display_cap: 0,
          first_token_compensation_ms: 0,
          first_token_floor_ms: 0,
        },
        expect.anything()
      )
    )
  })

  it('rejects a malformed name color without saving', async () => {
    const user = userEvent.setup()
    const { save } = renderDialog(existing)

    await user.type(screen.getByPlaceholderText('#RRGGBB'), 'red')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    expect(
      await screen.findByText('Name color must use #RRGGBB format')
    ).toBeInTheDocument()
    expect(save).not.toHaveBeenCalled()
  })

  it('enables token-based cache statistics and saves numeric adjustments', async () => {
    const user = userEvent.setup()
    const { save } = renderDialog(existing)

    const toggle = screen.getByRole('switch', { name: 'Show cache hit rate' })
    expect(toggle).not.toBeChecked()
    expect(screen.queryByLabelText('Cache hit threshold')).toBeNull()
    expect(screen.getByLabelText('Cache compensation')).toBeDisabled()
    await user.click(toggle)
    expect(screen.getByLabelText('Cache compensation')).toBeEnabled()
    await user.clear(screen.getByLabelText('Cache compensation'))
    await user.type(screen.getByLabelText('Cache compensation'), '5.8')
    await user.clear(screen.getByLabelText('Display cap'))
    await user.type(screen.getByLabelText('Display cap'), '96.75')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        '/api/channel-monitor/17',
        expect.objectContaining({
          cache_enabled: true,
          cache_compensation: 5.8,
          cache_display_cap: 96.75,
        }),
        expect.anything()
      )
    )
  })

  it('saves an unrelated edit after turning off cache statistics with invalid adjustments', async () => {
    const user = userEvent.setup()
    const { save } = renderDialog({
      ...existing,
      cache_enabled: true,
      cache_compensation: 2.25,
      cache_display_cap: 95,
    })
    const toggle = screen.getByRole('switch', { name: 'Show cache hit rate' })
    expect(toggle).toBeChecked()
    await user.clear(screen.getByLabelText('Display cap'))
    await user.click(toggle)
    await user.type(screen.getByLabelText('Display name'), ' 2')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        '/api/channel-monitor/17',
        expect.objectContaining({
          public_name: 'VIP lane 2',
          cache_enabled: false,
          cache_compensation: 2.25,
          cache_display_cap: 95,
        }),
        expect.anything()
      )
    )
  })
})

describe('MetricSettingsDialog', () => {
  const active = {
    ...existing,
    name_color: '#123ABC',
    public_enabled: false,
    cache_enabled: true,
    cache_hit_rate: 80,
    cache_read_tokens: 800,
    cache_input_tokens: 1000,
    cache_compensation: 5,
    cache_display_cap: 90,
    cache_display_rate: 85,
  }

  it('previews the raw token rate, applies a decimal cap and saves only monitor settings', async () => {
    const user = userEvent.setup()
    const { save, onOpenChange } = renderDialog(active, true)
    expect(
      screen.getByRole('dialog', { name: /VIP lane.*Metric settings/ })
    ).toBeVisible()
    const logged = screen.getByText('80%')
    const adjusted = screen.getByText('85%')
    const loggedHue = logged.style.getPropertyValue('--rate-hue')
    expect(loggedHue).not.toBe('')
    expect(
      Number(adjusted.style.getPropertyValue('--rate-hue'))
    ).toBeGreaterThan(Number(loggedHue))
    expect(
      screen.getByText('800 of 1,000 input tokens served from cache.')
    ).toBeVisible()
    expect(screen.queryByLabelText('Per-request threshold')).toBeNull()
    const cap = screen.getByLabelText('Display cap')
    await user.clear(cap)
    await user.type(cap, '51.75')
    const capped = screen.getByText('51.75%')
    expect(capped.style.getPropertyValue('--rate-hue')).not.toBe('')
    expect(Number(capped.style.getPropertyValue('--rate-hue'))).toBeLessThan(
      Number(loggedHue)
    )
    expect(screen.getByText(/Capped at 51.75%/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(save).toHaveBeenCalledWith(
      '/api/channel-monitor/17',
      {
        group: 'vip',
        public_name: 'VIP lane',
        name_color: '#123ABC',
        public_enabled: false,
        cache_enabled: true,
        cache_compensation: 5,
        cache_display_cap: 51.75,
        first_token_compensation_ms: 0,
        first_token_floor_ms: 0,
      },
      expect.anything()
    )
  })

  it('shows new token totals while preserving a draft adjustment on refresh', async () => {
    const user = userEvent.setup()
    const { refresh } = renderDialog(active, true)
    const compensation = screen.getByLabelText('Cache compensation')
    await user.clear(compensation)
    await user.type(compensation, '3')
    expect(screen.getByText('83%')).toBeVisible()
    refresh({
      ...active,
      cache_hit_rate: 50,
      cache_read_tokens: 1000,
      cache_input_tokens: 2000,
    })
    expect(compensation).toHaveValue('3')
    expect(screen.getByText('53%')).toBeVisible()
    expect(
      screen.getByText('1,000 of 2,000 input tokens served from cache.')
    ).toBeVisible()
  })

  it('keeps long names within the dialog and token totals readable on mobile', () => {
    const publicName = 'Codex'.repeat(24)
    renderDialog(
      {
        ...active,
        public_name: publicName,
        cache_input_tokens: 1_000_000_000,
        cache_read_tokens: 800_000_000,
      },
      true
    )
    expect(screen.getByTitle(publicName)).toHaveClass('truncate')
    expect(screen.getByRole('dialog')).toHaveClass('overflow-y-auto')
    expect(screen.getByText(/800,000,000 of 1,000,000,000/)).toHaveClass(
      '[overflow-wrap:anywhere]'
    )
  })

  it('previews and saves first-token seconds with cache statistics off', async () => {
    const user = userEvent.setup()
    const { save, refresh } = renderDialog(existing, true)
    const compensation = screen.getByLabelText('First-token compensation')
    const floor = screen.getByLabelText('Minimum first-token time')
    expect(compensation).toBeEnabled()
    await user.clear(compensation)
    await user.type(compensation, '0.625')
    await user.clear(floor)
    await user.type(floor, '1.3')
    expect(screen.getByText('1.3s')).toBeVisible()
    refresh({
      ...existing,
      average_first_token_ms: 800,
      display_first_token_ms: 800,
    })
    expect(screen.getAllByText('0.8s')).toHaveLength(2)
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        '/api/channel-monitor/17',
        expect.objectContaining({
          cache_enabled: false,
          first_token_compensation_ms: 625,
          first_token_floor_ms: 1300,
        }),
        expect.anything()
      )
    )
  })

  it('keeps saved first-token settings during an unrelated monitor edit', async () => {
    const user = userEvent.setup()
    const { save } = renderDialog({
      ...existing,
      first_token_compensation_ms: 550,
      first_token_floor_ms: 1200,
    })
    expect(screen.getByLabelText('First-token compensation')).toHaveValue(
      '0.55'
    )
    expect(screen.getByLabelText('Minimum first-token time')).toHaveValue('1.2')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        '/api/channel-monitor/17',
        expect.objectContaining({
          first_token_compensation_ms: 550,
          first_token_floor_ms: 1200,
        }),
        expect.anything()
      )
    )
  })

  it('does not invent a first-token time without streaming samples', () => {
    renderDialog(
      {
        ...existing,
        average_first_token_ms: null,
        display_first_token_ms: null,
        first_token_samples: 0,
        first_token_floor_ms: 1500,
      },
      true
    )
    expect(
      screen.getByText('No first-token samples in the last hour.')
    ).toBeVisible()
    expect(screen.queryByText('1.5s')).toBeNull()
  })

  it('discards cancelled edits on reopen', async () => {
    const user = userEvent.setup()
    const { save, refresh, onOpenChange } = renderDialog(active, true)
    await user.clear(screen.getByLabelText('Display cap'))
    await user.type(screen.getByLabelText('Display cap'), '75')
    expect(screen.getByText('75%')).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(save).not.toHaveBeenCalled()
    refresh(null)
    refresh(active)
    expect(screen.getByLabelText('Display cap')).toHaveValue('90')
  })

  it('distinguishes a measured zero hit rate from missing tokens', () => {
    renderDialog(
      {
        ...active,
        cache_hit_rate: 0,
        cache_read_tokens: 0,
        cache_display_rate: 5,
      },
      true
    )
    expect(screen.getByText('0%')).toBeVisible()
    expect(screen.getByText('5%')).toBeVisible()
    expect(
      screen.getByText('0 of 1,000 input tokens served from cache.')
    ).toBeVisible()
  })

  it('keeps both rates unavailable when the group has no eligible requests', () => {
    renderDialog(
      {
        ...existing,
        cache_enabled: true,
        cache_compensation: 10,
        cache_display_cap: 0,
      },
      true
    )
    const missing = screen.getAllByText('—')
    expect(missing).toHaveLength(2)
    for (const badge of missing) {
      expect(badge.style.getPropertyValue('--rate-hue')).toBe('')
    }
    expect(
      screen.getByText('No eligible requests to display.')
    ).toBeInTheDocument()
  })

  it('accepts a zero cap and distinguishes it from an unavailable rate', () => {
    renderDialog({ ...active, cache_display_cap: 0 }, true)
    expect(screen.getByText('0%')).toBeInTheDocument()
    expect(screen.getByLabelText('Display cap')).toHaveValue('0')
  })

  it('can enable token-based cache statistics with the keyboard', async () => {
    const user = userEvent.setup()
    const { save } = renderDialog(existing, true)
    const toggle = screen.getByRole('switch', { name: 'Show cache hit rate' })
    expect(toggle).not.toBeChecked()
    expect(screen.getByLabelText('Display cap')).toBeDisabled()
    toggle.focus()
    await user.keyboard(' ')
    expect(toggle).toBeChecked()
    expect(screen.getByLabelText('Display cap')).toBeEnabled()
    expect(screen.getAllByText('—')).toHaveLength(2)
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        '/api/channel-monitor/17',
        expect.objectContaining({
          cache_enabled: true,
          cache_compensation: 0,
          cache_display_cap: 100,
        }),
        expect.anything()
      )
    )
  })

  it('allows turning off cache displays without overwriting saved compensation and cap', async () => {
    const user = userEvent.setup()
    const { save } = renderDialog(active, true)
    await user.clear(screen.getByLabelText('Cache compensation'))
    await user.click(screen.getByRole('switch'))
    expect(screen.getByLabelText('Cache compensation')).toBeDisabled()
    expect(screen.queryByText('Group preview')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        '/api/channel-monitor/17',
        expect.objectContaining({
          cache_enabled: false,
          cache_compensation: 5,
          cache_display_cap: 90,
        }),
        expect.anything()
      )
    )
  })

  it.each([
    ['Cache compensation', '-1'],
    ['Cache compensation', '0.123'],
    ['Display cap', '100.01'],
    ['Display cap', 'abc'],
    ['First-token compensation', '-0.3'],
    ['Minimum first-token time', '0.0001'],
  ])('prevents saving %s with invalid input %s', async (label, value) => {
    const user = userEvent.setup()
    const { save } = renderDialog(active, true)
    const input = screen.getByLabelText(label)
    await user.clear(input)
    await user.type(input, value)
    await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'))
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(screen.queryByText('Group preview')).toBeNull()
    expect(save).not.toHaveBeenCalled()
  })

  it('keeps the draft open on a server rejection', async () => {
    const user = userEvent.setup()
    const { save, onOpenChange } = renderDialog(active, true)
    save.mockResolvedValueOnce({
      data: { success: false, message: 'Monitor unavailable' },
    })
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(save).toHaveBeenCalledOnce())
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
    )
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Cache compensation')).toHaveValue('5')
  })
})
