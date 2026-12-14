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
import dayjs from 'dayjs'
import { ChevronRight, Pencil, Settings2, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { GroupMultiplierBadge } from '@/components/group-badge'
import { GroupPriceRatio } from '@/components/group-price-ratio'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardHeader,
  CardFooter,
  CardTitle,
} from '@/components/ui/card'
import { formatPercent } from '@/lib/format'
import { cn } from '@/lib/utils'

import { rateBarClass, rateColorStyle } from '../lib/rate-color'
import type {
  ChannelStatus,
  ChannelStatusItem,
  ChannelStatusTimelinePoint,
} from '../types'
import { MonitorBrand } from './monitor-brand'
import { MonitorRates } from './monitor-rates'
import { ChannelStatusIndicator } from './status-summary'

function useStatusLabel() {
  const { t } = useTranslation()
  return (status: ChannelStatus) => {
    if (status === 'operational') return t('Operational')
    if (status === 'degraded') return t('Degraded')
    if (status === 'failed') return t('Failed')
    return t('No calls')
  }
}

function TimelinePoint(props: {
  point: ChannelStatusTimelinePoint
  bucketSeconds: number
}) {
  const { t } = useTranslation()
  const statusLabel = useStatusLabel()
  const range = `${dayjs.unix(props.point.start_at).format('HH:mm')}–${dayjs
    .unix(props.point.start_at + props.bucketSeconds)
    .format('HH:mm')}`
  const rate = props.point.success_rate
  const percentage = rate === null ? '' : ` · ${formatPercent(rate)}`
  const label = `${range} ${statusLabel(props.point.status)}${percentage} · ${t(
    '{{success}} succeeded, {{failure}} failed',
    {
      success: props.point.success_count,
      failure: props.point.failure_count,
    }
  )}`
  return (
    <span
      data-slot='timeline-point'
      data-status={props.point.status}
      className={cn(
        'h-2.5 min-w-0 flex-1 rounded-[3px] transition-transform hover:scale-y-125',
        rate === null
          ? 'bg-slate-200 dark:bg-slate-700'
          : cn('bg-current', rateBarClass)
      )}
      style={rateColorStyle(rate)}
      title={label}
      aria-label={label}
    />
  )
}

export function MonitorStatusCard(props: {
  monitor: ChannelStatusItem
  bucketSeconds: number
  onSelect: (monitor: ChannelStatusItem) => void
  onEdit?: (monitor: ChannelStatusItem) => void
  onDelete?: (monitor: ChannelStatusItem) => void
  onMetricSettings?: (monitor: ChannelStatusItem) => void
}) {
  const { t } = useTranslation()
  const m = props.monitor
  const first = m.timeline[0]
  const last = m.timeline.at(-1)
  const name = t('View {{name}} details', { name: m.public_name })
  return (
    <Card className='@container relative min-w-0 gap-0 rounded-[23px] border-2 border-[#ffcbd9] py-0 shadow-[2.5px_3px_0_#ffdae4] has-focus-visible:ring-2 has-focus-visible:ring-sky-500'>
      <Button
        variant='ghost'
        type='button'
        aria-label={name}
        onClick={() => props.onSelect(m)}
        className='h-auto min-w-0 flex-1 flex-col items-stretch justify-start gap-0 rounded-none border-0 p-0 text-start text-sm font-normal whitespace-normal hover:bg-transparent focus-visible:ring-0 dark:hover:bg-transparent'
      >
        <CardHeader className='flex-row items-center gap-2.5 border-none px-3.5 py-2.5 [&>span:first-child]:size-8 [&>span:first-child]:rounded-xl [&>span:first-child_svg]:size-5!'>
          <MonitorBrand name={m.public_name} />
          <div className='flex min-w-0 flex-1 flex-col gap-0.5'>
            <CardTitle
              data-slot='monitor-name'
              className='min-w-0 truncate text-[16px] leading-5 font-bold'
              title={m.public_name}
              style={m.name_color ? { color: m.name_color } : undefined}
            >
              {m.public_name}
            </CardTitle>
            {(m.group || m.group_ratio != null) && (
              <div className='text-muted-foreground flex min-w-0 items-center gap-1.5 text-xs leading-4'>
                {m.group && (
                  <span className='min-w-0 truncate' title={m.group}>
                    {t('Group')}: {m.group}
                  </span>
                )}
                {m.group_ratio != null && (
                  <GroupPriceRatio
                    ratio={m.group_ratio}
                    originalRatio={m.original_group_ratio}
                    className='inline-flex flex-row flex-wrap items-center gap-x-1.5'
                  >
                    <GroupMultiplierBadge
                      ratio={m.group_ratio}
                      className='h-[17px] min-w-0 px-1.5 text-[11px]'
                    />
                  </GroupPriceRatio>
                )}
              </div>
            )}
          </div>
          <ChannelStatusIndicator status={m.status} />
        </CardHeader>
        <CardContent className='@container mx-3.5 flex flex-1 flex-col border-t border-dashed border-[#ffcbd9] p-0 dark:border-slate-700'>
          <MonitorRates monitor={m} />
          <div
            className='mt-auto flex gap-1'
            aria-label={t('Status over the last hour')}
          >
            {m.timeline.map((point) => (
              <TimelinePoint
                key={point.start_at}
                point={point}
                bucketSeconds={props.bucketSeconds}
              />
            ))}
          </div>
          {first && last ? (
            <div className='mt-1 mb-1.5 flex justify-between text-[11px] text-slate-600 tabular-nums dark:text-slate-300'>
              {[
                first.start_at,
                first.start_at + (m.timeline.length * props.bucketSeconds) / 2,
                last.start_at + props.bucketSeconds,
              ].map((timestamp) => (
                <span key={timestamp}>
                  {dayjs.unix(timestamp).format('HH:mm')}
                </span>
              ))}
            </div>
          ) : null}
        </CardContent>
        <CardFooter
          className={cn(
            'min-h-8 gap-1.5 border-t border-solid border-slate-100 bg-[#f8fbff] px-3.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-900',
            props.onEdit && 'pe-28'
          )}
        >
          <span className='inline-flex items-center gap-0.5 font-semibold text-sky-700 dark:text-sky-300'>
            {t('Model breakdown')}
            <ChevronRight className='size-3.5' aria-hidden />
          </span>
          {m.group && !m.public_enabled && (
            <span className='text-muted-foreground text-[11px]'>
              {t('Staff only')}
            </span>
          )}
        </CardFooter>
      </Button>
      {props.onMetricSettings && (
        <div className='text-muted-foreground absolute end-2 bottom-0 flex h-8 items-center gap-0.5'>
          <Button
            type='button'
            variant='ghost'
            size='icon-sm'
            aria-label={`${t('Metric settings')} · ${m.public_name}`}
            title={t('Metric settings')}
            onClick={() => props.onMetricSettings?.(m)}
          >
            <Settings2 aria-hidden />
          </Button>
          {props.onEdit && (
            <Button
              type='button'
              variant='ghost'
              size='icon-sm'
              aria-label={t('Edit')}
              title={t('Edit')}
              onClick={() => props.onEdit?.(m)}
            >
              <Pencil className='size-3.5' aria-hidden />
            </Button>
          )}
          {props.onDelete && (
            <Button
              type='button'
              variant='ghost'
              size='icon-sm'
              aria-label={t('Delete')}
              title={t('Delete')}
              onClick={() => props.onDelete?.(m)}
            >
              <Trash2 className='size-3.5' aria-hidden />
            </Button>
          )}
        </div>
      )}
    </Card>
  )
}
