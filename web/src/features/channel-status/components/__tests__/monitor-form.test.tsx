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
import { CacheSettingsDialog } from '../cache-settings-dialog'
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
  cache_hit_threshold: 0,
  cache_hit_share: null,
  cache_hit_count: 0,
  cache_request_count: 0,
  timeline: [],
}

function renderDialog(monitor: ChannelStatusItem | null, cacheOnly = false) {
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
      {cacheOnly ? (
        <CacheSettingsDialog monitor={current} onOpenChange={onOpenChange} />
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
        cache_hit_threshold: 0,
        cache_compensation: 0,
        cache_display_cap: 100,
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
    await user.click(screen.getByRole('switch'))
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        '/api/channel-monitor/17',
        {
          group: 'vip',
          public_name: 'Premium',
          name_color: '',
          public_enabled: false,
          cache_hit_threshold: 0,
          cache_compensation: 2.25,
          cache_display_cap: 0,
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

  it('sends the cache hit threshold as a number', async () => {
    const user = userEvent.setup()
    const { save } = renderDialog(existing)

    await user.type(screen.getByLabelText('Cache hit threshold'), '80')
    await user.clear(screen.getByLabelText('Cache compensation'))
    await user.type(screen.getByLabelText('Cache compensation'), '5.8')
    await user.clear(screen.getByLabelText('Display cap'))
    await user.type(screen.getByLabelText('Display cap'), '96.75')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        '/api/channel-monitor/17',
        expect.objectContaining({
          cache_hit_threshold: 80,
          cache_compensation: 5.8,
          cache_display_cap: 96.75,
        }),
        expect.anything()
      )
    )
  })

  it('turns the cache figure off when the threshold is cleared', async () => {
    const user = userEvent.setup()
    const { save } = renderDialog({ ...existing, cache_hit_threshold: 80 })

    const threshold = screen.getByLabelText('Cache hit threshold')
    expect(threshold).toHaveValue('80')
    await user.clear(threshold)
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        '/api/channel-monitor/17',
        expect.objectContaining({ cache_hit_threshold: 0 }),
        expect.anything()
      )
    )
  })

  it.each(['0', '101', '12.5', 'abc'])(
    'rejects the cache hit threshold %s without saving',
    async (value) => {
      const user = userEvent.setup()
      const { save } = renderDialog(existing)

      await user.type(screen.getByLabelText('Cache hit threshold'), value)
      await user.click(screen.getByRole('button', { name: 'Save' }))

      expect(
        await screen.findByText(
          'Cache hit threshold must be from 1 to 100, or empty'
        )
      ).toBeInTheDocument()
      expect(save).not.toHaveBeenCalled()
    }
  )
})

describe('CacheSettingsDialog', () => {
  const active = {
    ...existing,
    name_color: '#123ABC',
    public_enabled: false,
    cache_hit_threshold: 80,
    cache_hit_share: 50,
    cache_request_count: 4,
    cache_hit_count: 2,
    cache_compensation: 5,
    cache_display_cap: 90,
    cache_display_share: 55,
  }

  it('previews the raw share, applies a decimal cap and saves only monitor settings', async () => {
    const user = userEvent.setup()
    const { save, onOpenChange } = renderDialog(active, true)
    expect(
      screen.getByRole('dialog', { name: /VIP lane.*Cache settings/ })
    ).toBeVisible()
    expect(screen.getByText('50%')).toBeInTheDocument()
    expect(screen.getByText('55%')).toBeInTheDocument()
    const cap = screen.getByLabelText('Display cap')
    await user.clear(cap)
    await user.type(cap, '51.75')
    expect(screen.getByText('51.75%')).toBeInTheDocument()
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
        cache_hit_threshold: 80,
        cache_compensation: 5,
        cache_display_cap: 51.75,
      },
      expect.anything()
    )
  })

  it('recomputes at the inclusive histogram boundary and keeps the draft on refresh', async () => {
    const user = userEvent.setup()
    const bins = Array<number>(101).fill(0)
    bins[0] = bins[79] = bins[80] = bins[100] = 1
    const { refresh } = renderDialog(
      { ...active, cache_hit_histogram: bins },
      true
    )
    const threshold = screen.getByLabelText('Per-request threshold')
    await user.clear(threshold)
    await user.type(threshold, '79')
    expect(screen.getByText('75%')).toBeInTheDocument()
    expect(screen.getByText('80%')).toBeInTheDocument()
    expect(screen.getByText(/3 of 4 eligible/)).toBeInTheDocument()
    const updated = [...bins]
    updated[0] = 2
    refresh({ ...active, cache_hit_histogram: updated })
    expect(threshold).toHaveValue('79')
    expect(screen.getByText('65%')).toBeInTheDocument()
    await user.clear(threshold)
    await user.type(threshold, '100')
    expect(screen.getByText('25%')).toBeInTheDocument()
  })

  it('keeps long monitor names within the dialog and the threshold above both inputs on mobile', () => {
    const publicName = 'Codex'.repeat(24)
    renderDialog({ ...active, public_name: publicName }, true)
    expect(screen.getByTitle(publicName)).toHaveClass('truncate')
    expect(screen.getByRole('dialog')).toHaveClass('overflow-y-auto')
    const thresholdCell = screen
      .getByLabelText('Per-request threshold')
      .closest('[data-slot="form-item"]')
    expect(thresholdCell).toHaveClass('first:col-span-2', 'sm:first:col-span-1')
  })

  it('withholds the forecast without a histogram, then discards cancelled edits', async () => {
    const user = userEvent.setup()
    const { save, refresh, onOpenChange } = renderDialog(active, true)
    const threshold = screen.getByLabelText('Per-request threshold')
    await user.clear(threshold)
    await user.type(threshold, '95')
    expect(screen.getAllByText('—')).toHaveLength(2)
    expect(
      screen.getByText('Save to calculate the rate for this threshold.')
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(save).not.toHaveBeenCalled()
    refresh(null)
    refresh(active)
    expect(screen.getByLabelText('Per-request threshold')).toHaveValue('80')
  })

  it('keeps both rates unavailable when the group has no eligible requests', () => {
    renderDialog(
      {
        ...existing,
        cache_hit_threshold: 80,
        cache_compensation: 10,
        cache_display_cap: 0,
      },
      true
    )
    expect(screen.getAllByText('—')).toHaveLength(2)
    expect(
      screen.getByText('No eligible requests to display.')
    ).toBeInTheDocument()
  })

  it('accepts a zero cap and distinguishes it from an unavailable rate', () => {
    renderDialog({ ...active, cache_display_cap: 0 }, true)
    expect(screen.getByText('0%')).toBeInTheDocument()
    expect(screen.getByLabelText('Display cap')).toHaveValue('0')
  })

  it('can enable a previously disabled monitor with the keyboard at 80 percent', async () => {
    const user = userEvent.setup()
    const { save } = renderDialog(existing, true)
    const toggle = screen.getByRole('switch', { name: 'Show cache pass rate' })
    expect(toggle).not.toBeChecked()
    expect(screen.getByLabelText('Display cap')).toBeDisabled()
    toggle.focus()
    await user.keyboard(' ')
    expect(toggle).toBeChecked()
    expect(screen.getByLabelText('Per-request threshold')).toHaveValue('80')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        '/api/channel-monitor/17',
        expect.objectContaining({
          cache_hit_threshold: 80,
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
    expect(screen.getByLabelText('Per-request threshold')).toBeDisabled()
    expect(screen.queryByText('Group preview')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        '/api/channel-monitor/17',
        expect.objectContaining({
          cache_hit_threshold: 0,
          cache_compensation: 5,
          cache_display_cap: 90,
        }),
        expect.anything()
      )
    )
  })

  it.each([
    ['Per-request threshold', '0'],
    ['Per-request threshold', '1.5'],
    ['Cache compensation', '-1'],
    ['Cache compensation', '0.123'],
    ['Display cap', '100.01'],
    ['Display cap', 'abc'],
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
