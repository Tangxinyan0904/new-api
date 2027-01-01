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
  ArrowDownRight,
  ArrowUpRight,
  ChartPie,
  Coins,
  TrendingUp,
  WalletCards,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { StatusBadge } from '@/components/status-badge'
import { Card } from '@/components/ui/card'

import { useCostFormat } from '../hooks/use-cost-format'
import { profitMargin, type CostReport } from '../lib/cost-report'
import type { CostComparison } from '../types'

export function ChannelCostSummary({
  report,
  previous,
}: {
  report: CostReport
  previous?: CostComparison
}) {
  const { t } = useTranslation()
  const { money, pct, number } = useCostFormat()
  const previousProfit = previous ? previous.used - previous.cost : null
  const comparison = {
    today: t('Yesterday to this time'),
    yesterday: t('Day before yesterday'),
    week: t('Previous 7 days to this time'),
  }[report.range]
  const metrics = [
    {
      key: 'used',
      title: t('Site usage'),
      before: previous?.used,
      icon: Coins,
    },
    {
      key: 'cost',
      title: t('Upstream cost'),
      before: previous?.cost,
      icon: WalletCards,
    },
    {
      key: 'profit',
      title: t('Profit'),
      before: previousProfit,
      icon: TrendingUp,
    },
    {
      key: 'margin',
      title: t('Profit margin'),
      before:
        previous && previousProfit !== null
          ? profitMargin(previous.used, previousProfit)
          : null,
      icon: ChartPie,
    },
  ] as const

  return (
    <Card className='cost-metrics'>
      {metrics.map(({ key, title, before, icon: Icon }) => {
        const value = report.total[key]
        const format = key === 'margin' ? pct : money
        let change: number | null = null
        if (value !== null && before != null) {
          if (key === 'margin') change = value - before
          else if (before > 0) change = (100 * (value - before)) / before
        }
        const delta = change === null ? null : Math.round(change * 10) / 10
        let tone: 'info' | 'danger' | 'success' = 'info'
        if (key !== 'cost' && delta) tone = delta < 0 ? 'danger' : 'success'
        return (
          <section key={key} aria-label={title}>
            <div className='flex flex-wrap items-center gap-2'>
              <span className='cost-symbol'>
                <Icon aria-hidden='true' size={15} />
              </span>
              <h3>{title}</h3>
              {key === 'cost' && report.estimated && (
                <StatusBadge
                  copyable={false}
                  label={t('Includes estimates')}
                  variant='neutral'
                />
              )}
            </div>
            <div className='cost-amount'>
              <strong
                className={value !== null && value < 0 ? 'cost-loss' : ''}
              >
                {format(value)}
              </strong>
              {delta !== null && (
                <StatusBadge
                  variant={tone}
                  copyable={false}
                  className='cost-delta'
                >
                  {delta !== 0 &&
                    (delta > 0 ? (
                      <ArrowUpRight aria-label={t('Increase')} size={13} />
                    ) : (
                      <ArrowDownRight aria-label={t('Decrease')} size={13} />
                    ))}
                  {key === 'margin'
                    ? t('{{value}} pp', { value: number(Math.abs(delta)) })
                    : pct(Math.abs(delta))}
                </StatusBadge>
              )}
            </div>
            <small>
              {before == null ? (
                t('No comparison yet')
              ) : (
                <>
                  {' '}
                  {comparison} <span>{format(before)}</span>
                  {previous?.estimated && key !== 'used' && (
                    <span className='cost-prior-estimate'>
                      {' '}
                      · {t('Estimated')}
                    </span>
                  )}
                </>
              )}
            </small>
          </section>
        )
      })}
    </Card>
  )
}
