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
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useSidebarData } from '@/hooks/use-sidebar-data'
import { api } from '@/lib/api'

import { buildCostReport } from '../../lib/cost-report'
import type { ChannelUpstreamAccount } from '../../types'
import {
  UpstreamAccounts,
  UpstreamBalanceSection,
} from '../upstream-balance-section'

let authUser: { id: number; role: number } | null = null

vi.mock('@/stores/auth-store', () => ({
  useAuthStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ auth: { user: authUser } }),
}))

function account(
  overrides: Partial<ChannelUpstreamAccount>
): ChannelUpstreamAccount {
  return {
    ref: 'billing-7',
    kind: 'sub2api',
    base_url: 'https://api.example.com',
    channel_ids: [7],
    balance: 100,
    daily_spend: 40,
    days_left: 2.5,
    low: false,
    ...overrides,
  }
}

function report(...accounts: ChannelUpstreamAccount[]) {
  return buildCostReport([], { channels: [], accounts }, 'today')
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  authUser = null
})

describe('UpstreamBalanceSection', () => {
  it('shows the current balance, spend and remaining time in account details', () => {
    render(<UpstreamAccounts report={report(account({}))} open={vi.fn()} />)
    expect(screen.getByText('api.example.com')).toBeVisible()
    expect(screen.getByText('$100')).toBeVisible()
    expect(screen.getByText('$40')).toBeVisible()
    expect(screen.getByText('2.5 days')).toBeVisible()
  })

  it('counts hours and warns when less than a day is left', () => {
    render(
      <UpstreamBalanceSection
        report={report(account({ balance: 10, days_left: 0.25, low: true }))}
        open={vi.fn()}
      />
    )
    expect(screen.getByText('6 hours')).toBeVisible()
    expect(screen.getByText('1 under 1 day')).toBeVisible()
  })

  it('distinguishes zero, unavailable, stale and idle accounts', () => {
    render(
      <UpstreamBalanceSection
        report={report(
          account({ balance: 0, days_left: 0, low: true }),
          account({ ref: 'b', daily_spend: 0, days_left: null }),
          account({
            ref: 'c',
            balance: 0,
            error: { key: 'unavailable' },
            missing_balance: true,
          }),
          account({
            ref: 'd',
            balance: 99,
            error: { key: 'unavailable' },
            last_success_at: 123,
          })
        )}
        open={vi.fn()}
      />
    )
    expect(screen.getByText('Used up')).toBeVisible()
    expect(screen.getByText('No recent spending')).toBeVisible()
    expect(screen.getByText('Unavailable')).toBeVisible()
    expect(screen.getByText('Last known balance')).toBeVisible()
    expect(screen.getByText('$99')).toBeVisible()
  })
})

function SidebarHarness() {
  const admin = useSidebarData().navGroups.find((group) => group.id === 'admin')
  const costs = admin?.items.find((item) => item.url === '/channel-costs')
  return <output data-testid='cost-badge'>{costs?.badge ?? 'none'}</output>
}

describe('low balance sidebar badge', () => {
  it('counts the upstream accounts with less than a day left for staff', async () => {
    authUser = { id: 1, role: 100 }
    vi.spyOn(api, 'get').mockImplementation(async (url: string) => {
      if (url === '/api/channel-cost/upstream') {
        return {
          data: {
            success: true,
            data: {
              low_count: 2,
            },
          },
        }
      }
      return { data: { success: true, data: {} } }
    })
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SidebarHarness />
      </QueryClientProvider>
    )

    expect(await screen.findByText('2')).toBeInTheDocument()
    expect(api.get).toHaveBeenCalledWith('/api/channel-cost/upstream', {
      params: { summary: true },
    })
  })

  it('does not ask signed-out viewers', () => {
    const get = vi.spyOn(api, 'get')
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SidebarHarness />
      </QueryClientProvider>
    )

    expect(screen.getByTestId('cost-badge')).toHaveTextContent('none')
    expect(get).not.toHaveBeenCalledWith(
      '/api/channel-cost/upstream',
      expect.anything()
    )
  })
})
