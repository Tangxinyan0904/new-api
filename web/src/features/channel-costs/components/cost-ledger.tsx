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

import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronRight,
  TrendingDown,
  TriangleAlert,
} from 'lucide-react'
import { useState, type Ref } from 'react'
import { useTranslation } from 'react-i18next'

import { StaticDataTable } from '@/components/data-table'
import { EmptyState } from '@/components/empty-state'
import { StatusBadge } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import {
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

import { useCostFormat } from '../hooks/use-cost-format'
import {
  totalCosts,
  upstreamName,
  type CostPanel,
  type CostReport,
  type CostRow,
  type Dimension,
} from '../lib/cost-report'
import { CostIdentity, CostSearch, CostSwitch, Profit } from './cost-controls'

type SortKey = 'used' | 'cost' | 'profit' | 'margin'

export interface LedgerFilter {
  mode: Dimension
  term: string
  loss: boolean
  alerts: boolean
}

export function CostLedger({
  report,
  open,
  filter,
  setFilter,
  ref,
}: {
  report: CostReport
  open: (panel: CostPanel) => void
  filter: LedgerFilter
  setFilter: (value: LedgerFilter) => void
  ref?: Ref<HTMLDivElement>
}) {
  const { t } = useTranslation()
  const { money, pct, number, ratio } = useCostFormat()
  const { mode, term, loss, alerts } = filter
  const [sort, setSort] = useState<{ by: SortKey; desc: boolean }>({
    by: 'used',
    desc: true,
  })
  const group = mode === 'group'
  const rows = report[mode]
  const losses = rows.filter((r) => r.profit < 0).length
  const keyword = term.trim().toLowerCase()
  const shown = rows
    .filter((row) => {
      if (alerts && !row.check?.alert) return false
      if (loss && row.profit >= 0) return false
      if (!keyword) return true
      return row.parts.some((p) => {
        const accounts = p.allocations.map((item) =>
          report.accounts.get(item.ref)
        )
        return [
          p.group.name,
          p.channel.name,
          `#${p.channel.id}`,
          p.channel.upstream_billing?.account_name,
          ...(p.channel.upstream_billing?.accounts?.map((a) => a.name) ?? []),
          ...accounts.map((a) => a && upstreamName(a)),
        ]
          .join(' ')
          .toLowerCase()
          .includes(keyword)
      })
    })
    .sort((a, b) => {
      const x = a[sort.by],
        y = b[sort.by]
      if (x === null || y === null) {
        return Number(x === null) - Number(y === null)
      }
      return sort.desc ? y - x : x - y
    })
  const total = totalCosts(shown)
  const source = (row: CostRow) => {
    const { group: g, channel, allocations, estimated } = row.parts[0]
    if (group) {
      return (
        <StatusBadge
          label={ratio(g.ratio)}
          variant='neutral'
          copyable={false}
        />
      )
    }
    if (estimated) {
      return channel.ratio === null
        ? t('Site usage')
        : `${t('Cost ratio')} ${ratio(channel.ratio)}`
    }
    if (allocations.length > 1) {
      return t('{{count}} accounts', { count: allocations.length })
    }
    const account = report.accounts.get(allocations[0]?.ref)
    return account ? upstreamName(account) : t('Upstream bill')
  }

  const headings = [
    ['used', t('Site usage')],
    ['cost', t('Upstream cost')],
    ['profit', t('Profit')],
    ['margin', t('Profit margin')],
  ] as const
  return (
    <Card ref={ref} className='cost-ledger'>
      <div className='cost-tools'>
        <h3>{t('Cost details')}</h3>
        <CostSwitch
          label={t('Group by')}
          value={mode}
          onChange={(v: Dimension) => {
            setFilter({ ...filter, mode: v, term: '', alerts: false })
          }}
          options={[
            ['group', t('By group')],
            ['channel', t('By channel')],
          ]}
        />
        <div className='cost-filters'>
          <CostSearch
            label={
              group
                ? t('Search groups or channels')
                : t('Search channels, IDs or accounts')
            }
            value={term}
            onChange={(term) => setFilter({ ...filter, term })}
          />
          <Button
            size='sm'
            variant='outline'
            className='cost-filter'
            aria-pressed={loss}
            onClick={() => setFilter({ ...filter, loss: !loss })}
          >
            <TrendingDown aria-hidden='true' /> {t('Losses only')}{' '}
            <span>{number(losses)}</span>
          </Button>
          <Button
            size='sm'
            variant='outline'
            className='cost-filter cost-alert-toggle'
            aria-pressed={alerts}
            onClick={() =>
              setFilter({ ...filter, alerts: !alerts, mode: 'channel' })
            }
          >
            <TriangleAlert aria-hidden='true' />
            {t('Anomalies only')} <span>{number(report.alerts.length)}</span>
          </Button>
        </div>
      </div>
      {shown.length === 0 ? (
        <div className='cost-empty'>
          <EmptyState
            title={rows.length ? t('No results') : t('No channels yet')}
          />
          {rows.length > 0 && (
            <Button
              variant='link'
              onClick={() => {
                setFilter({ ...filter, term: '', alerts: false, loss: false })
              }}
            >
              {t('Clear filters')}
            </Button>
          )}
        </div>
      ) : (
        <StaticDataTable
          className='cost-table'
          tableProps={{ 'aria-label': t('Cost details') }}
        >
          <TableHeader>
            <TableRow>
              <TableHead>
                {group ? t('Group name') : t('Channel name')}
              </TableHead>
              <TableHead>
                {group ? t('Group ratio') : t('Cost source')}
              </TableHead>
              <TableHead>{group ? t('Channels') : t('Groups')}</TableHead>
              {headings.map(([key, label]) => {
                const current = sort.by === key
                const arrow = sort.desc ? ArrowDown : ArrowUp
                const Icon = current ? arrow : ArrowUpDown
                const direction = sort.desc ? 'descending' : 'ascending'
                return (
                  <TableHead key={key} aria-sort={current ? direction : 'none'}>
                    <Button
                      size='xs'
                      variant='ghost'
                      onClick={() =>
                        setSort({ by: key, desc: !current || !sort.desc })
                      }
                    >
                      {label}
                      <Icon aria-hidden='true' />
                    </Button>
                  </TableHead>
                )
              })}
              <TableHead>
                <span className='sr-only'>{t('Details')}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((row) => {
              const name = row.name || t('Ungrouped')
              const details = () => open({ type: mode, key: row.key })
              return (
                <TableRow key={row.key} onClick={details}>
                  <TableCell>
                    <Button
                      className='cost-name'
                      variant='ghost'
                      aria-label={t('View details for {{name}}', { name })}
                      onClick={(event) => {
                        event.stopPropagation()
                        details()
                      }}
                    >
                      <CostIdentity
                        name={name}
                        brand={
                          group ? name : `${name} ${row.parts[0].group.name}`
                        }
                      />
                      {group ? (
                        <small className='cost-mobile-rate'>
                          {ratio(row.parts[0].group.ratio)}
                        </small>
                      ) : (
                        <small>#{row.key}</small>
                      )}
                      {row.check?.alert && (
                        <TriangleAlert
                          className='cost-warn'
                          aria-label={t('Profit alert')}
                        />
                      )}
                    </Button>
                  </TableCell>
                  <TableCell>
                    <span className='block truncate'>{source(row)}</span>
                  </TableCell>
                  <TableCell>{number(row.parts.length)}</TableCell>
                  <TableCell>
                    <small>{t('Site usage')}</small>
                    {money(row.used)}
                  </TableCell>
                  <TableCell>
                    <small>
                      {row.estimated ? t('Estimated cost') : t('Upstream cost')}
                    </small>
                    {row.estimated && (
                      <StatusBadge
                        label={t('Estimated')}
                        variant='warning'
                        copyable={false}
                      />
                    )}
                    {money(row.cost)}
                  </TableCell>
                  <TableCell>
                    <small>{t('Profit')}</small>
                    <Profit value={row.profit} money={money} />
                  </TableCell>
                  <TableCell>
                    <div
                      className={row.profit < 0 ? 'cost-loss' : 'cost-profit'}
                    >
                      {row.margin !== null && (
                        <Progress
                          aria-hidden='true'
                          value={Math.min(100, Math.abs(row.margin))}
                        />
                      )}
                      <span>
                        {pct(row.margin)}
                        {row.check?.alert && row.check.shortfall !== null && (
                          <small className='cost-warn block'>
                            {t('{{value}} pp', {
                              value: number(-row.check.shortfall),
                            })}
                          </small>
                        )}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell>
                    <ChevronRight size={15} aria-hidden='true' />
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </StaticDataTable>
      )}
      <div className='cost-foot'>
        <span>
          {group
            ? t('{{count}} groups', { count: shown.length })
            : t('{{count}} channels', { count: shown.length })}
        </span>
        <span>
          {t('Usage')} <b>{money(total.used)}</b>
        </span>
        <span>
          {t('Cost')} <b>{money(total.cost)}</b>
        </span>
        <span>
          {t('Profit')} <Profit value={total.profit} money={money} />
        </span>
      </div>
    </Card>
  )
}
