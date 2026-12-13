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
import { CheckCircle2, Clock3, Database } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { formatNumber, formatPercent } from '@/lib/format'
import { cn } from '@/lib/utils'

import { formatAverageDuration } from '../lib/status-format'
import type { ChannelStatusItem } from '../types'

export function MonitorRates(props: { monitor: ChannelStatusItem }) {
  const { t } = useTranslation()
  const m = props.monitor
  const showCache = m.cache_hit_threshold > 0
  const share = m.cache_display_share ?? m.cache_hit_share
  const adjusted = share !== m.cache_hit_share
  const key =
    'flex flex-wrap items-center gap-x-1 gap-y-0.5 text-[13px] leading-5 font-medium text-slate-600 dark:text-slate-300'
  const value =
    'mt-1 block text-[1.7rem] leading-tight font-bold tracking-tight tabular-nums'
  return (
    <div className='grid w-full grid-cols-[0.9fr_1.2fr] items-start py-4'>
      <div data-slot='monitor-metric' className='min-w-0 pe-2'>
        <span className={key}>
          <CheckCircle2 className='size-3.5' aria-hidden />
          {t('Success rate')}
        </span>
        <strong className={value}>
          {m.success_rate === null ? '—' : formatPercent(m.success_rate)}
        </strong>
      </div>
      {showCache ? (
        <div
          data-slot='monitor-metric'
          className='min-w-0 border-s border-slate-200 ps-3 @sm:ps-5 dark:border-slate-700'
          title={t(
            '{{hits}} of {{total}} successful requests with input in the last hour reached a {{threshold}}% cache hit rate',
            {
              hits: formatNumber(m.cache_hit_count),
              total: formatNumber(m.cache_request_count),
              threshold: m.cache_hit_threshold,
            }
          )}
        >
          <span className={key}>
            <Database
              className='size-3.5 text-sky-600 dark:text-sky-300'
              aria-hidden
            />
            <span>{t('Cache pass rate')}</span>
            <span className='rounded-md bg-sky-50 px-1.5 text-[11px] font-semibold text-sky-800 dark:bg-sky-950 dark:text-sky-200'>
              ≥ {formatPercent(m.cache_hit_threshold)}
            </span>
          </span>
          <span className='flex flex-wrap items-baseline gap-x-1.5'>
            <strong className={cn(value, 'text-[#147acb] dark:text-sky-300')}>
              {share === null ? '—' : formatPercent(share)}
            </strong>
            {adjusted ? (
              <span className='text-[11px] font-medium text-slate-600 dark:text-slate-300'>
                {t('Adjusted')}
              </span>
            ) : null}
          </span>
        </div>
      ) : (
        <div data-slot='monitor-metric' className='min-w-0 border-s ps-4'>
          <span className={key}>
            <Clock3 className='size-3.5' aria-hidden />
            {t('Average duration')}
          </span>
          <strong className={value}>
            {m.average_duration_ms === null
              ? '—'
              : formatAverageDuration(m.average_duration_ms)}
          </strong>
        </div>
      )}
    </div>
  )
}
