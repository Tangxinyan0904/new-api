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
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import type {
  ChannelStatusItem,
  ChannelStatusResponse,
  ChannelStatusTimelinePoint,
} from '../../types'

let authUser: { id: number; role: number } | null = null

vi.mock('@/stores/auth-store', () => ({
  useAuthStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ auth: { user: authUser } }),
}))

const { ChannelStatus } = await import('@/features/channel-status')

const WINDOW_START = 1_786_838_400

function timeline(
  first: Partial<ChannelStatusTimelinePoint>
): ChannelStatusTimelinePoint[] {
  return Array.from({ length: 12 }, (_, index) => ({
    start_at: WINDOW_START + index * 300,
    status: 'operational' as const,
    success_rate: 100,
    success_count: 10,
    failure_count: 0,
    average_duration_ms: 2000,
    ...(index === 1
      ? { success_rate: 95, success_count: 19, failure_count: 1 }
      : {}),
    ...(index === 0 ? first : {}),
  }))
}

const vip: ChannelStatusItem = {
  id: 17,
  public_name: 'VIP lane',
  name_color: '#123ABC',
  group: 'vip',
  group_ratio: 0.16,
  average_first_token_ms: 1250,
  display_first_token_ms: 800,
  first_token_compensation_ms: 450,
  first_token_floor_ms: 400,
  first_token_samples: 80,
  group_category: 'Chinese models and others',
  public_enabled: false,
  status: 'operational',
  success_rate: 99.2,
  success_count: 111,
  failure_count: 1,
  average_duration_ms: 2500,
  cache_enabled: true,
  cache_hit_rate: 63.5,
  cache_compensation: 5,
  cache_display_cap: 90,
  cache_display_rate: 68.5,
  cache_read_tokens: 1270,
  cache_input_tokens: 2000,
  timeline: timeline({
    status: 'degraded',
    success_rate: 50,
    success_count: 1,
    failure_count: 1,
  }),
}

const quiet: ChannelStatusItem = {
  id: 18,
  public_name: 'Quiet group',
  name_color: '',
  group: 'Gemini-fast',
  group_ratio: 0.05,
  average_first_token_ms: null,
  display_first_token_ms: null,
  first_token_samples: 0,
  group_category: 'Gemini',
  public_enabled: true,
  status: 'unknown',
  success_rate: null,
  success_count: 0,
  failure_count: 0,
  average_duration_ms: null,
  cache_enabled: false,
  cache_hit_rate: null,
  cache_display_rate: null,
  cache_read_tokens: 0,
  cache_input_tokens: 0,
  timeline: timeline({}).map((point) => ({
    ...point,
    status: 'unknown' as const,
    success_rate: null,
    success_count: 0,
    average_duration_ms: null,
  })),
}

function renderPage(staff: boolean, publicItem: ChannelStatusItem = quiet) {
  authUser = staff ? { id: 1, role: 100 } : { id: 2, role: 1 }
  const items = staff
    ? [vip, quiet]
    : [
        {
          ...publicItem,
          group: undefined,
          first_token_compensation_ms: undefined,
          first_token_floor_ms: undefined,
          cache_compensation: undefined,
          cache_display_cap: undefined,
        },
      ]
  const status: ChannelStatusResponse = {
    last_updated_at: WINDOW_START + 3000,
    window_start: WINDOW_START,
    bucket_seconds: 300,
    counts: {
      operational: items.filter((item) => item.status === 'operational').length,
      degraded: 0,
      failed: 0,
      unknown: items.filter((item) => item.status === 'unknown').length,
    },
    items,
  }
  const get = vi.spyOn(api, 'get').mockImplementation(async (url: string) => {
    if (url === '/api/channel-monitor/status') {
      return { data: { success: true, data: status } }
    }
    if (url === '/api/channel-monitor/status/17') {
      return {
        data: {
          success: true,
          data: {
            last_updated_at: WINDOW_START + 3000,
            monitor: items.find((item) => item.id === vip.id),
            models: [
              {
                model: 'gpt-5',
                average_first_token_ms: 1800,
                display_first_token_ms: 1350,
                first_token_samples: 70,
                status: 'operational',
                success_rate: 100,
                success_count: 100,
                cache_hit_rate: 89,
                cache_display_rate: 90,
                cache_input_tokens: 1000,
                cache_read_tokens: 890,
                failure_count: 0,
                average_duration_ms: 2000,
              },
              {
                model: 'claude',
                average_first_token_ms: 420,
                display_first_token_ms: 420,
                first_token_samples: 10,
                status: 'operational',
                success_rate: 1000 / 11,
                success_count: 10,
                failure_count: 1,
                cache_hit_rate: 38,
                cache_display_rate: 43,
                cache_input_tokens: 1000,
                cache_read_tokens: 380,
                average_duration_ms: 3500,
              },
              {
                model: 'image',
                average_first_token_ms: null,
                display_first_token_ms: null,
                first_token_samples: 0,
                status: 'operational',
                success_rate: 100,
                cache_input_tokens: 0,
                cache_read_tokens: 0,
                success_count: 1,
                cache_hit_rate: null,
                cache_display_rate: null,
                failure_count: 0,
                average_duration_ms: 3000,
              },
            ],
          },
        },
      }
    }
    throw new Error(`Unexpected request ${url}`)
  })
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <ChannelStatus />
    </QueryClientProvider>
  )
  return get
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  authUser = null
})

describe('ChannelStatus', () => {
  it('shows the group rate, requests and adjusted first token instead of duration', async () => {
    renderPage(true)
    const card = await screen.findByRole('button', {
      name: 'View VIP lane details',
    })

    expect(within(card).getByText('99.2%')).toBeInTheDocument()
    expect(within(card).getByText('112')).toBeInTheDocument()
    expect(within(card).getByText('0.16x')).toBeVisible()
    expect(within(card).getByText('Average first token')).toBeVisible()
    expect(within(card).getByText('0.8s')).toBeVisible()
    expect(within(card).queryByText('2.5s')).toBeNull()
    expect(within(card).queryByText('Average duration')).toBeNull()
  })

  it('shows only the displayed metrics on the card and in hover text', async () => {
    renderPage(true)
    const card = await screen.findByRole('button', {
      name: 'View VIP lane details',
    })

    const cache = within(card)
      .getByText('Cache hit rate')
      .closest('[data-slot="monitor-metric"]')
    expect(cache).not.toHaveTextContent('≥')
    expect(cache).toHaveTextContent('68.5%')
    expect(cache).not.toHaveTextContent('Adjusted')
    expect(
      within(card).queryAllByTitle(
        /Logged cache|input tokens|Measured first token|63\.5%|1\.25s/i
      )
    ).toHaveLength(0)
  })

  it('keeps first-token timing available without cache statistics and keeps a measured zero distinct from no samples', async () => {
    renderPage(false, {
      ...quiet,
      average_first_token_ms: 200,
      display_first_token_ms: 0,
      first_token_samples: 1,
    })
    const card = within(
      await screen.findByRole('button', { name: 'View Quiet group details' })
    )
    expect(card.getByText('Average first token')).toBeVisible()
    expect(card.getByText('0s')).toBeVisible()
    expect(card.queryByText('Adjusted')).toBeNull()
    expect(card.queryByText('Cache hit rate')).toBeNull()
  })

  it('shows a viewer discount beside the group alias without exposing the internal name', async () => {
    renderPage(false, {
      ...quiet,
      group_ratio: 0.06,
      original_group_ratio: 0.16,
    })
    const card = within(
      await screen.findByRole('button', { name: 'View Quiet group details' })
    )
    expect(card.getByText('0.06x')).toBeVisible()
    expect(card.getByText('0.16x').closest('del')).not.toBeNull()
    expect(card.queryByText(/Gemini-fast/)).toBeNull()
  })

  it('leaves out the cache figure when the monitor disables cache statistics', async () => {
    renderPage(true)
    const card = await screen.findByRole('button', {
      name: 'View Quiet group details',
    })

    expect(within(card).queryByText('Cache hit rate')).toBeNull()
    expect(card.querySelectorAll('[data-slot="monitor-metric"]')).toHaveLength(
      3
    )
  })

  it('draws twelve five-minute bars oldest first with their outcomes', async () => {
    renderPage(true)
    const card = await screen.findByRole('button', {
      name: 'View VIP lane details',
    })

    const bars = card.querySelectorAll('[data-slot="timeline-point"]')
    expect(bars).toHaveLength(12)
    expect(bars[0]).toHaveAttribute('data-status', 'degraded')
    expect(bars[0].getAttribute('aria-label')).toContain(
      '1 succeeded, 1 failed'
    )
    expect(bars[11]).toHaveAttribute('data-status', 'operational')
    expect(bars[1]).toHaveAttribute('title', expect.stringContaining('95%'))
    expect(bars[11]).toHaveAttribute('title', expect.stringContaining('100%'))
    const hue = (bar: Element) =>
      Number((bar as HTMLElement).style.getPropertyValue('--rate-hue'))
    expect(hue(bars[0])).toBeLessThan(hue(bars[1]))
    expect(hue(bars[1])).toBeLessThan(hue(bars[11]))
    expect(hue(bars[1])).toBeGreaterThan(110)
    expect(hue(bars[11])).toBeGreaterThanOrEqual(140)
  })

  it('says no calls for a group without traffic', async () => {
    renderPage(true)
    const card = await screen.findByRole('button', {
      name: 'View Quiet group details',
    })

    expect(within(card).getByRole('status')).toHaveTextContent('No calls')
    expect(within(card).getAllByText('—')).toHaveLength(2)
    expect(
      card.querySelector('[data-slot="timeline-point"]')
    ).not.toHaveAttribute('style')
  })

  it('opens the per-model breakdown when a card is chosen', async () => {
    const user = userEvent.setup()
    renderPage(true)

    await user.click(
      await screen.findByRole('button', { name: 'View VIP lane details' })
    )

    const rows = await screen.findAllByText(/^(gpt-5|claude|image)$/)
    expect(rows.map((row) => row.textContent)).toEqual([
      'gpt-5',
      'claude',
      'image',
    ])
    const panel = within(screen.getByRole('dialog'))
    expect(panel.getByText('90%')).toBeVisible()
    expect(panel.getByRole('progressbar', { name: /claude/ })).toHaveAttribute(
      'aria-valuenow',
      '43'
    )
    expect(panel.getAllByText('—')).toHaveLength(2)
    expect(panel.getByText('0.8s')).toBeVisible()
    expect(panel.getByText('1.35s')).toBeVisible()
    expect(panel.getByText('0.42s')).toBeVisible()
    expect(panel.queryByText('Average duration')).toBeNull()
    expect(panel.getAllByRole('progressbar')).toHaveLength(2)
    expect(panel.getByText('43%')).toBeVisible()
    const color = panel.getByText('90%').style.getPropertyValue('--rate-hue')
    expect(color).not.toBe('')
    expect(
      panel
        .getByRole('progressbar', { name: /gpt-5/ })
        .style.getPropertyValue('--rate-hue')
    ).toBe(color)
    expect(
      panel.getByText('43%').style.getPropertyValue('--rate-hue')
    ).not.toBe(color)
    expect(panel.getByRole('progressbar', { name: /gpt-5/ })).toHaveAttribute(
      'aria-valuenow',
      '90'
    )
    expect(panel.getByText('68.5%')).toBeVisible()
    expect(panel.getByText(/Streaming samples/)).toHaveTextContent('80')
  })

  it.each([
    { role: 'viewer', staff: false },
    { role: 'admin', staff: true },
  ])(
    'shows only final measurements in the $role breakdown, including hover text and accessible descriptions',
    async ({ staff }) => {
      const user = userEvent.setup()
      renderPage(staff, { ...vip, public_enabled: true })

      await user.click(
        await screen.findByRole('button', { name: 'View VIP lane details' })
      )
      const dialog = screen.getByRole('dialog')
      const panel = within(dialog)
      expect(await panel.findByText('gpt-5')).toBeVisible()
      expect(panel.getByText('90%')).toBeVisible()
      const raw =
        /compensation|display cap|group adjustment|adjusted|logged cache|input tokens|measured first token|63\.5%|89%|38%|1\.25s|1\.8s/i
      expect(dialog).not.toHaveTextContent(raw)
      expect(panel.queryAllByTitle(raw)).toHaveLength(0)
      for (const bar of panel.getAllByRole('progressbar')) {
        expect(bar).not.toHaveAccessibleDescription(raw)
      }
      if (!staff) {
        expect(
          panel.queryByRole('button', { name: 'Metric settings' })
        ).toBeNull()
      }
    }
  )

  it('filters by model category even with no calls and returns to all monitors', async () => {
    const user = userEvent.setup()
    renderPage(true)
    const group = await screen.findByRole('radiogroup', {
      name: 'Filter by group category',
    })
    expect(group).toHaveClass('grid-cols-6', 'sm:flex')
    const filters = within(group)
    const choices = filters.getAllByRole('radio')
    expect(choices).toHaveLength(5)
    for (const [index, label] of [
      'All 2',
      'GPT 0',
      'Claude 0',
      'Gemini 1',
      'Chinese models and others 1',
    ].entries()) {
      expect(choices[index]).toHaveAccessibleName(label)
    }
    expect(choices[0]).toBeChecked()
    expect(choices[3].closest('label')).toHaveClass('col-span-3')
    expect(choices[4].closest('label')).toHaveClass('col-span-3')
    expect(screen.queryByRole('button', { name: /No calls 1/ })).toBeNull()
    const filter = filters.getByRole('radio', { name: 'Gemini 1' })
    await user.click(filter)
    expect(filter).toBeChecked()
    expect(choices[0]).not.toBeChecked()
    expect(
      screen.getByRole('button', { name: 'View Quiet group details' })
    ).toBeVisible()
    expect(
      screen.queryByRole('button', { name: 'View VIP lane details' })
    ).toBeNull()
    await user.click(screen.getByRole('radio', { name: 'All 2' }))
    const card = screen.getByRole('button', { name: 'View VIP lane details' })
    card.focus()
    await user.keyboard('{Enter}')
    expect(await screen.findByText('gpt-5')).toBeVisible()
  })

  it('uses the server category for a public alias without revealing the internal group', async () => {
    const user = userEvent.setup()
    const get = renderPage(false, {
      ...quiet,
      public_name: 'Premium',
      group_category: 'GPT',
    })
    const gpt = await screen.findByRole('radio', { name: 'GPT 1' })
    await user.click(gpt)
    expect(gpt).toBeChecked()
    expect(
      screen.getByRole('button', { name: 'View Premium details' })
    ).toBeVisible()
    expect(screen.queryByText(/Gemini-fast/)).toBeNull()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('radio', { name: 'Claude 0' })).toBeChecked()
    expect(
      screen.queryByRole('button', { name: 'View Premium details' })
    ).toBeNull()
    expect(get).not.toHaveBeenCalledWith('/api/channel-monitor/status/18')
  })

  it.each([
    ['CoDeX-fast', 'GPT'],
    ['ClAuDe-gpt', 'Claude'],
    ['Pro-GeMiNi', 'Gemini'],
    ['DeepSeek', 'Chinese models and others'],
  ])(
    'uses the key selector rules for %s when the server has no category',
    async (name, category) => {
      renderPage(false, {
        ...quiet,
        public_name: name,
        group_category: undefined,
      })
      expect(
        await screen.findByRole('radio', { name: `${category} 1` })
      ).toBeVisible()
    }
  )

  it('loads raw model readings only when staff expand the breakdown in metric settings', async () => {
    const user = userEvent.setup()
    const get = renderPage(true)
    await user.click(
      await screen.findByRole('button', { name: 'Metric settings · VIP lane' })
    )
    expect(
      await screen.findByRole('switch', { name: 'Show cache hit rate' })
    ).toBeChecked()
    expect(get).not.toHaveBeenCalledWith('/api/channel-monitor/status/17')
    const settings = within(screen.getByRole('dialog'))
    expect(settings.getByText('63.5%')).toBeVisible()
    expect(settings.getByText('1.25s')).toBeVisible()
    expect(settings.getByText(/1,270 of 2,000 input tokens/)).toBeVisible()
    const trigger = settings.getByRole('button', { name: 'Model breakdown' })
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    trigger.focus()
    await user.keyboard('{Enter}')
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(await settings.findByText('gpt-5')).toBeVisible()
    expect(settings.getByText('1.8s')).toBeVisible()
    expect(settings.getByText('89%')).toBeVisible()
    expect(settings.getByText(/890 of 1,000 input tokens/)).toBeVisible()
    expect(settings.getByText('38%')).toBeVisible()
    expect(settings.getByText(/380 of 1,000 input tokens/)).toBeVisible()
    expect(settings.getAllByText('—')).toHaveLength(2)
    await user.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
  })

  it('lets staff retry unavailable model readings without losing draft settings', async () => {
    const user = userEvent.setup()
    const get = renderPage(true)
    await user.click(
      await screen.findByRole('button', { name: 'Metric settings · VIP lane' })
    )
    const settings = within(screen.getByRole('dialog'))
    const compensation = settings.getByLabelText('Cache compensation')
    await user.clear(compensation)
    await user.type(compensation, '4')
    get.mockRejectedValueOnce(new Error('No snapshot'))
    await user.click(settings.getByRole('button', { name: 'Model breakdown' }))
    expect(
      await settings.findByText('Channel details unavailable')
    ).toBeVisible()
    await user.click(settings.getByRole('button', { name: 'Retry' }))
    expect(await settings.findByText('gpt-5')).toBeVisible()
    expect(compensation).toHaveValue('4')
  })

  it('shows the no-calls message in metric settings when the group is idle', async () => {
    const user = userEvent.setup()
    const get = renderPage(true)
    await user.click(
      await screen.findByRole('button', {
        name: 'Metric settings · Quiet group',
      })
    )
    const settings = within(screen.getByRole('dialog'))
    get.mockResolvedValueOnce({
      data: {
        success: true,
        data: { last_updated_at: WINDOW_START, monitor: quiet, models: [] },
      },
    })
    await user.click(settings.getByRole('button', { name: 'Model breakdown' }))
    expect(await settings.findByText('No calls in the last hour')).toBeVisible()
    expect(settings.getByRole('button', { name: 'Save' })).toBeEnabled()
  })

  it('keeps a long display name accessible and shows a zero cap to ordinary users', async () => {
    const name = 'Codex '.repeat(20).trim()
    renderPage(false, {
      ...vip,
      public_name: name,
      public_enabled: true,
      cache_display_rate: 0,
    })
    const card = await screen.findByRole('button', {
      name: `View ${name} details`,
    })
    expect(within(card).getByText(name)).toHaveClass('truncate')
    expect(within(card).getByText('0%')).toBeVisible()
    expect(
      within(card).getByText('0%').style.getPropertyValue('--rate-hue')
    ).not.toBe('')
    expect(within(card).queryByText('Adjusted')).toBeNull()
    expect(screen.queryByRole('button', { name: /Metric settings/ })).toBeNull()
  })

  it('keeps filter controls available if no monitors match', async () => {
    const user = userEvent.setup()
    renderPage(true)
    await user.click(await screen.findByRole('radio', { name: 'Claude 0' }))
    expect(screen.getByText('No matching monitors')).toBeVisible()
    expect(screen.getByRole('radio', { name: 'All 2' })).toBeEnabled()
  })

  it('lets staff see the group and add, edit or delete monitors', async () => {
    renderPage(true)
    await screen.findByRole('button', { name: 'View VIP lane details' })

    expect(screen.getByRole('button', { name: 'Add monitor' })).toBeVisible()
    expect(screen.getByText('Group: vip')).toBeInTheDocument()
    expect(screen.getByText('Staff only')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Edit' })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: 'Delete' })).toHaveLength(2)
  })

  it('saves the full list in a custom order even while filtered, then restores price order', async () => {
    const user = userEvent.setup()
    const save = vi
      .spyOn(api, 'put')
      .mockResolvedValue({ data: { success: true } })
    renderPage(true)
    await user.click(await screen.findByRole('radio', { name: 'Gemini 1' }))
    await user.click(screen.getByRole('button', { name: 'Card order' }))
    const panel = within(screen.getByRole('dialog'))
    expect(panel.queryByRole('button', { name: /Remove / })).toBeNull()
    await user.click(panel.getByRole('button', { name: 'Move Quiet group up' }))
    await user.click(panel.getByRole('button', { name: 'Save' }))
    expect(save).toHaveBeenCalledWith(
      '/api/channel-monitor/order',
      { ids: [18, 17] },
      expect.anything()
    )
    await user.click(screen.getByRole('button', { name: 'Card order' }))
    const reset = within(screen.getByRole('dialog'))
    await user.click(reset.getByRole('button', { name: 'Sort by price' }))
    await user.click(reset.getByRole('button', { name: 'Save' }))
    expect(save).toHaveBeenLastCalledWith(
      '/api/channel-monitor/order',
      { ids: [] },
      expect.anything()
    )
  })

  it('moves a card with the keyboard and discards unsaved changes on cancel', async () => {
    const user = userEvent.setup()
    const save = vi.spyOn(api, 'put')
    renderPage(true)
    await user.click(await screen.findByRole('button', { name: 'Card order' }))
    const dialog = within(screen.getByRole('dialog'))
    const handle = dialog.getByRole('button', {
      name: 'Drag Quiet group to reorder',
    })
    handle.focus()
    await user.keyboard('{ArrowUp}')
    expect(
      dialog.getByRole('button', { name: 'Move Quiet group up' })
    ).toBeDisabled()
    expect(dialog.getByText('Manual order')).toBeVisible()
    await user.click(dialog.getByRole('button', { name: 'Cancel' }))
    expect(save).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Card order' }))
    expect(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Move VIP lane up',
      })
    ).toBeDisabled()
  })

  it('shows users the public monitors without management controls', async () => {
    renderPage(false)
    await screen.findByRole('button', { name: 'View Quiet group details' })

    expect(screen.queryByRole('button', { name: 'Add monitor' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Card order' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
    expect(screen.queryByText(/^Group:/)).toBeNull()
    expect(screen.queryByRole('button', { name: /Metric settings/ })).toBeNull()
  })
})
