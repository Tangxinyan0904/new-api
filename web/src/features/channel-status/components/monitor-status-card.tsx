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
import {
  ChevronRight,
  Clock3,
  Layers,
  Pencil,
  Settings2,
  Trash2,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardHeader,
  CardFooter,
  CardTitle,
} from '@/components/ui/card'
import { formatNumber, formatPercent } from '@/lib/format'
import { cn } from '@/lib/utils'

import { rateBarClass, rateColorStyle } from '../lib/rate-color'
import { formatAverageDuration } from '../lib/status-format'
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
        'h-3.5 min-w-0 flex-1 rounded-[4px] transition-transform hover:scale-y-125',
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
  onCacheSettings?: (monitor: ChannelStatusItem) => void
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
        <CardHeader className='flex-row items-center gap-2.5 border-none px-4 py-4 @sm:px-5'>
          <MonitorBrand name={m.public_name} />
          <CardTitle
            data-slot='monitor-name'
            className='min-w-0 flex-1 truncate text-[17px] font-bold'
            title={m.public_name}
            style={m.name_color ? { color: m.name_color } : undefined}
          >
            {m.public_name}
          </CardTitle>
          <ChannelStatusIndicator status={m.status} />
        </CardHeader>
        <CardContent className='mx-4 flex flex-1 flex-col border-t border-dashed border-[#ffcbd9] p-0 @sm:mx-5 dark:border-slate-700'>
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
            <div className='mt-1.5 mb-3 flex justify-between text-[11.5px] text-slate-600 tabular-nums dark:text-slate-300'>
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
            'min-h-12 flex-wrap gap-x-3 gap-y-1 border-t border-solid border-slate-100 bg-[#f8fbff] px-4 py-2 text-xs text-slate-600 @sm:px-5 dark:border-slate-700 dark:text-slate-300',
            props.onCacheSettings && 'pe-11 @sm:pe-12'
          )}
        >
          <span data-slot='monitor-metric' className='flex items-center gap-1'>
            <Layers className='hidden size-3.5 @xs:block' aria-hidden />
            {t('Requests')}{' '}
            <b className='text-[13px] text-slate-800 tabular-nums dark:text-slate-100'>
              {formatNumber(m.success_count + m.failure_count)}
            </b>
          </span>
          {m.cache_enabled ? (
            <span
              data-slot='monitor-metric'
              className='flex items-center gap-1'
            >
              <Clock3 className='hidden size-3.5 @xs:block' aria-hidden />
              {t('Average duration')}{' '}
              <b className='text-[13px] text-slate-800 tabular-nums dark:text-slate-100'>
                {m.average_duration_ms === null
                  ? '—'
                  : formatAverageDuration(m.average_duration_ms)}
              </b>
            </span>
          ) : null}
          <span className='ms-auto inline-flex items-center gap-0.5 font-semibold text-sky-700 dark:text-sky-300'>
            {t('Model breakdown')}
            <ChevronRight className='size-3.5' aria-hidden />
          </span>
        </CardFooter>
      </Button>
      {props.onCacheSettings ? (
        <div className='relative h-0'>
          <Button
            type='button'
            variant='ghost'
            size='icon-sm'
            className='absolute end-2 bottom-2 text-slate-600 dark:text-slate-300'
            aria-label={`${t('Cache settings')} · ${m.public_name}`}
            title={t('Cache settings')}
            onClick={() => props.onCacheSettings?.(m)}
          >
            <Settings2 aria-hidden />
          </Button>
        </div>
      ) : null}
      {m.group !== undefined ? (
        <div className='flex min-w-0 items-center gap-1 border-t px-3 py-1.5 text-xs text-slate-600 dark:text-slate-300'>
          <span className='min-w-0 flex-1 truncate' title={m.group}>
            {t('Group')}: {m.group}
          </span>
          {!m.public_enabled ? (
            <span className='shrink-0'>{t('Staff only')}</span>
          ) : null}
          {props.onEdit ? (
            <Button
              variant='ghost'
              size='icon-sm'
              aria-label={t('Edit')}
              title={t('Edit')}
              onClick={() => props.onEdit?.(m)}
            >
              <Pencil className='size-3.5' aria-hidden />
            </Button>
          ) : null}
          {props.onDelete ? (
            <Button
              variant='ghost'
              size='icon-sm'
              aria-label={t('Delete')}
              title={t('Delete')}
              onClick={() => props.onDelete?.(m)}
            >
              <Trash2 className='size-3.5' aria-hidden />
            </Button>
          ) : null}
        </div>
      ) : null}
    </Card>
  )
}
