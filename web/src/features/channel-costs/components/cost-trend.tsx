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

import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from 'recharts'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { ChartContainer, ChartTooltip } from '@/components/ui/chart'
import { getCurrencyLabel } from '@/lib/currency'

import { useCostFormat } from '../hooks/use-cost-format'
import type { ChannelCostRange, CostTrendPoint } from '../types'
import { CostSwitch } from './cost-controls'

export function CostTrend({
  points,
  range,
}: {
  points: CostTrendPoint[]
  range: ChannelCostRange
}) {
  const { t } = useTranslation()
  const { money, axis, tick } = useCostFormat()
  const id = useId().replaceAll(':', '')
  const [mode, setMode] = useState<'period' | 'total'>('period')
  const [visible, setVisible] = useState({ used: true, cost: true })
  const config = {
    used: { color: 'var(--cost-blue)', label: t('Site usage') },
    cost: { color: 'var(--cost-teal)', label: t('Upstream cost') },
  }
  let used = 0
  const series = points.map((p) => {
    used += p.used
    return {
      label: tick(p.start, range),
      used: mode === 'total' ? used : p.used,
      cost: mode === 'total' ? p.cumulative_cost : p.cost,
      estimated: p.estimated,
    }
  })
  const keys = ['used', 'cost'] as const
  const gap = series.some((p) => p.cost === null)
  return (
    <Card className='cost-trend cost-block'>
      <div className='cost-between'>
        <h3>{t('Usage and cost trends')}</h3>
        <CostSwitch
          label={t('Trend view')}
          value={mode}
          onChange={setMode}
          options={[
            ['period', range === 'week' ? t('Daily') : t('Hourly')],
            ['total', t('Cumulative')],
          ]}
        />
      </div>
      <div className='cost-legend'>
        {keys.map((k) => (
          <Button
            key={k}
            size='xs'
            variant='ghost'
            aria-pressed={visible[k]}
            onClick={() => {
              const other = k === 'used' ? 'cost' : 'used'
              setVisible({
                ...visible,
                [k]: !visible[k],
                [other]: visible[other] || visible[k],
              })
            }}
          >
            <i style={{ background: config[k].color }} />
            {config[k].label}
          </Button>
        ))}
        <small className='ms-auto'>{getCurrencyLabel()}</small>
      </div>
      <ChartContainer
        config={config}
        className='cost-plot'
        aria-label={t('Usage and cost trends')}
      >
        <AreaChart
          data={series}
          margin={{ top: 9, right: 18, left: 8, bottom: 0 }}
          accessibilityLayer
        >
          <defs>
            {keys.map((k) => (
              <linearGradient key={k} id={id + k} x1='0' x2='0' y1='0' y2='1'>
                <stop
                  offset='0%'
                  stopColor={config[k].color}
                  stopOpacity={0.18}
                />
                <stop
                  offset='100%'
                  stopColor={config[k].color}
                  stopOpacity={0.01}
                />
              </linearGradient>
            ))}
          </defs>
          <CartesianGrid
            vertical={false}
            stroke='var(--cost-line)'
            strokeDasharray='3 2'
          />
          <XAxis
            dataKey='label'
            tick={{ fill: 'var(--cost-dim)' }}
            tickLine={false}
            axisLine={false}
            tickMargin={10}
            minTickGap={31}
            interval='preserveStartEnd'
          />
          <YAxis
            width='auto'
            tick={{ fill: 'var(--cost-dim)' }}
            tickLine={false}
            axisLine={false}
            tickMargin={9}
            tickFormatter={axis}
            tickCount={5}
          />
          <ChartTooltip
            filterNull={false}
            isAnimationActive={false}
            cursor={{ stroke: 'var(--cost-dim)', strokeDasharray: '3 3' }}
            content={({ active, payload }) => {
              const point = payload?.[0]?.payload as
                | (typeof series)[number]
                | undefined
              if (!active || !point) return null
              return (
                <div className='cost-tip'>
                  <b>{point.label}</b>
                  {keys
                    .filter((k) => visible[k])
                    .map((k) => (
                      <div key={k}>
                        <span>
                          {k === 'cost' &&
                          point.cost !== null &&
                          point.estimated
                            ? t('Estimated cost')
                            : config[k].label}
                        </span>
                        <b>
                          {point[k] === null ? t('No data') : money(point[k])}
                        </b>
                      </div>
                    ))}
                </div>
              )
            }}
          />
          {keys
            .filter((k) => visible[k])
            .map((k) => (
              <Area
                key={k}
                type='monotone'
                dataKey={k}
                name={config[k].label}
                stroke={config[k].color}
                strokeWidth={2.2}
                fill={`url(#${id + k})`}
                isAnimationActive={false}
                connectNulls={false}
                dot={({ cx, cy, index }) => {
                  const isolated =
                    series[index - 1]?.[k] == null &&
                    series[index + 1]?.[k] == null
                  if (
                    cy == null ||
                    series[index]?.[k] == null ||
                    (!isolated && index !== series.length - 1)
                  ) {
                    return <g key={index} />
                  }
                  return (
                    <circle
                      key={index}
                      cx={cx}
                      cy={cy}
                      r={4}
                      stroke='var(--cost-surface)'
                      strokeWidth={2}
                      fill={config[k].color}
                    />
                  )
                }}
              />
            ))}
        </AreaChart>
      </ChartContainer>
      {gap && visible.cost && (
        <small>{t('Gaps indicate missing upstream cost history.')}</small>
      )}
    </Card>
  )
}
