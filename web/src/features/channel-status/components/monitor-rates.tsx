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
import { CheckCircle2, Database, Layers, Timer } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { formatNumber, formatPercent } from '@/lib/format'
import { cn } from '@/lib/utils'

import { rateColorStyle, rateTextClass } from '../lib/rate-color'
import {
  formatCacheTokenSummary,
  formatFirstTokenTime,
} from '../lib/status-format'
import type { ChannelModelStatus, ChannelStatusItem } from '../types'

type Timing = Pick<
  ChannelModelStatus,
  'average_first_token_ms' | 'display_first_token_ms' | 'first_token_samples'
>

export function FirstTokenMetric(props: { timing: Timing; detail?: boolean }) {
  const { t } = useTranslation()
  const raw = props.timing.average_first_token_ms
  const displayed = props.timing.display_first_token_ms ?? raw
  const adjusted = raw != null && displayed !== raw
  return (
    <span
      data-slot='monitor-metric'
      className={cn(
        'inline-flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5',
        !props.detail &&
          '@max-[23rem]:gap-x-0.5 @max-[23rem]:text-[11px] @max-[23rem]:[&_b]:text-xs'
      )}
      title={
        raw == null
          ? undefined
          : `${t('Measured first token')} ${formatFirstTokenTime(raw)} · ${t('Streaming samples')} ${formatNumber(props.timing.first_token_samples)}`
      }
    >
      {!props.detail && (
        <Timer aria-hidden className='hidden size-3.5 @min-[25rem]:block' />
      )}
      <span>{t('Average first token')}</span>
      <b className='text-foreground text-[13px] font-semibold'>
        {formatFirstTokenTime(displayed)}
      </b>
      {adjusted && (
        <span className='text-muted-foreground text-[10.5px] @max-[23rem]:text-[10px]'>
          {t('Adjusted')}
        </span>
      )}
      {props.detail && adjusted && (
        <span className='text-muted-foreground text-xs'>
          ({t('Measured first token')} <span>{formatFirstTokenTime(raw)}</span>)
        </span>
      )}
    </span>
  )
}

export function MonitorRates(props: { monitor: ChannelStatusItem }) {
  const { t } = useTranslation()
  const m = props.monitor
  const rate = m.cache_display_rate
  const adjusted = rate !== null && rate !== m.cache_hit_rate
  const tokens = m.cache_enabled ? formatCacheTokenSummary(t, m) : undefined
  const key =
    'flex flex-wrap items-center gap-x-1 text-[12px] leading-4 font-medium text-muted-foreground'
  const value =
    'mt-0.5 block text-[clamp(1.125rem,6.2cqw,1.45rem)] leading-tight font-bold tracking-tight tabular-nums'
  return (
    <div
      className={cn(
        'grid w-full items-center gap-y-2 py-3',
        m.cache_enabled
          ? 'grid-cols-[0.9fr_1.1fr] @min-[18rem]:grid-cols-[0.84fr_1fr_1.32fr] @min-[18rem]:@max-[23rem]:grid-cols-[0.83fr_1fr_1.38fr]'
          : 'grid-cols-[1fr_1.35fr]'
      )}
    >
      <div data-slot='monitor-metric' className='min-w-0 pe-1'>
        <span className={key}>
          <CheckCircle2 className='size-3.5' aria-hidden />
          {t('Success rate')}
        </span>
        <strong
          className={cn(value, rateTextClass)}
          style={rateColorStyle(m.success_rate)}
        >
          {m.success_rate === null ? '—' : formatPercent(m.success_rate)}
        </strong>
      </div>
      {m.cache_enabled && (
        <div
          data-slot='monitor-metric'
          className='min-w-0 border-s px-2 @max-[23rem]:px-1.5 @min-[24rem]:px-3'
          title={
            adjusted
              ? `${t('Logged cache hit rate')} ${formatPercent(m.cache_hit_rate)} · ${tokens}`
              : tokens
          }
        >
          <span className={key}>
            <Database className='size-3.5' aria-hidden />
            <span>{t('Cache hit rate')}</span>
          </span>
          <span className='flex flex-wrap items-baseline gap-x-1'>
            <strong
              className={cn(value, rateTextClass)}
              style={rateColorStyle(rate)}
            >
              {rate === null ? '—' : formatPercent(rate)}
            </strong>
            {adjusted && (
              <span className='text-muted-foreground text-[10.5px] leading-3'>
                {t('Adjusted')}
              </span>
            )}
          </span>
        </div>
      )}
      <div
        className={cn(
          'text-muted-foreground flex min-w-0 flex-col gap-1 border-s ps-2 text-xs leading-4 tabular-nums @max-[23rem]:ps-1.5 @min-[24rem]:ps-3',
          m.cache_enabled &&
            '@max-[18rem]:col-span-2 @max-[18rem]:flex-row @max-[18rem]:flex-wrap @max-[18rem]:justify-between @max-[18rem]:border-0 @max-[18rem]:ps-0'
        )}
      >
        <span
          data-slot='monitor-metric'
          className='inline-flex flex-wrap items-center gap-x-1'
        >
          <Layers aria-hidden className='hidden size-3.5 @min-[25rem]:block' />
          <span>{t('Requests')}</span>
          <b className='text-foreground text-[13px] font-semibold'>
            {formatNumber(m.success_count + m.failure_count)}
          </b>
        </span>
        <FirstTokenMetric timing={m} />
      </div>
    </div>
  )
}
