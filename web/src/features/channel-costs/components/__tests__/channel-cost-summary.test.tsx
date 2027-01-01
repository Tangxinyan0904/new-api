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
import { describe, expect, test } from 'vitest'

import { formatQuota } from '@/lib/format'

import { buildCostReport } from '../../lib/cost-report'
import type { ChannelCostGroup } from '../../types'
import { ChannelCostSummary } from '../channel-cost-summary'

const usage = { quota: 1000, base_quota: 4000 }
const groups: ChannelCostGroup[] = [
  {
    name: 'default',
    ratio: 1,
    channels: [
      {
        id: 1,
        name: 'relay',
        type: 1,
        status: 1,
        ratio: 0.1,
        upstream_billing: null,
        newapi_login: null,
        today: usage,
        yesterday: usage,
        week: usage,
      },
    ],
  },
]

describe('ChannelCostSummary', () => {
  test.each(['today', 'yesterday', 'week'] as const)(
    'shows usage, cost, profit and margin for %s',
    (range) => {
      const report = buildCostReport(
        groups,
        { channels: [], accounts: [] },
        range
      )
      render(
        <ChannelCostSummary
          report={report}
          previous={{ used: 500, cost: 250, estimated: false }}
        />
      )
      for (const [label, value] of [
        ['Site usage', formatQuota(1000)],
        ['Upstream cost', formatQuota(400)],
        ['Profit', formatQuota(600)],
        ['Profit margin', '60%'],
      ]) {
        const card = screen.getByRole('region', { name: label })
        expect(within(card).getByText(value)).toBeVisible()
      }
      expect(screen.getByText('10 pp')).toBeInTheDocument()
      expect(screen.getByText('Includes estimates')).toBeInTheDocument()
    }
  )

  test('does not invent margins or comparisons for an empty period', () => {
    render(
      <ChannelCostSummary
        report={buildCostReport([], { channels: [], accounts: [] }, 'today')}
      />
    )
    expect(
      within(screen.getByRole('region', { name: 'Profit margin' })).getByText(
        '—'
      )
    ).toBeInTheDocument()
    expect(screen.getAllByText('No comparison yet')).toHaveLength(4)
  })
})
