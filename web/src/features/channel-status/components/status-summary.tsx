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
  CheckCircle2,
  CircleHelp,
  CircleX,
  TriangleAlert,
  History,
  type LucideIcon,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { StatusBadge, type StatusVariant } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import { formatTimestampToDate, formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

import type { ChannelStatus, ChannelStatusResponse } from '../types'

type StatusPresentation = {
  icon: LucideIcon
  label: string
  variant: StatusVariant
}

export function ChannelStatusIndicator(props: {
  status: ChannelStatus
  size?: 'sm' | 'md' | 'lg'
}) {
  const { t } = useTranslation()
  let presentation: StatusPresentation

  if (props.status === 'operational') {
    presentation = {
      icon: CheckCircle2,
      label: t('Operational'),
      variant: 'success',
    }
  } else if (props.status === 'degraded') {
    presentation = {
      icon: TriangleAlert,
      label: t('Degraded'),
      variant: 'warning',
    }
  } else if (props.status === 'failed') {
    presentation = {
      icon: CircleX,
      label: t('Failed'),
      variant: 'danger',
    }
  } else {
    presentation = {
      icon: CircleHelp,
      label: t('No calls'),
      variant: 'neutral',
    }
  }

  return (
    <StatusBadge
      role='status'
      label={presentation.label}
      icon={presentation.icon}
      variant={presentation.variant}
      size={props.size}
      copyable={false}
      className={cn(
        'h-6 shrink-0 rounded-full px-2.5 text-xs font-semibold',
        props.status === 'operational' &&
          'bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300',
        props.status === 'degraded' &&
          'bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
        props.status === 'failed' &&
          'bg-rose-50 text-rose-700 dark:bg-rose-950 dark:text-rose-300',
        props.status === 'unknown' &&
          'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
      )}
    />
  )
}

export type StatusFilter = ChannelStatus | 'all'

export function StatusSummary(props: {
  data: ChannelStatusResponse
  value: StatusFilter
  onChange: (filter: StatusFilter) => void
}) {
  const { t } = useTranslation()
  const { counts, items, bucket_seconds, last_updated_at } = props.data
  const filters: {
    status: StatusFilter
    label: string
    count: number
    dot?: string
  }[] = [
    { status: 'all', label: t('All'), count: items.length },
    {
      status: 'operational',
      label: t('Operational'),
      count: counts.operational,
      dot: 'bg-[#39c79f]',
    },
    {
      status: 'degraded',
      label: t('Degraded'),
      count: counts.degraded,
      dot: 'bg-[#ffb343]',
    },
    {
      status: 'failed',
      label: t('Failed'),
      count: counts.failed,
      dot: 'bg-[#fc7586]',
    },
    {
      status: 'unknown',
      label: t('No calls'),
      count: counts.unknown,
      dot: 'bg-slate-300',
    },
  ]
  return (
    <section
      aria-label={t('Channel status summary')}
      className='flex flex-wrap items-center justify-between gap-x-4 gap-y-3'
    >
      <div className='flex min-w-0 flex-wrap gap-1 sm:gap-2'>
        {filters.map(({ status, label, count, dot }) => (
          <Button
            key={status}
            variant='ghost'
            type='button'
            size='sm'
            aria-pressed={props.value === status}
            className='h-7 gap-0.5 rounded-full border border-slate-200 px-1.5 text-xs font-medium text-slate-600 aria-pressed:border-sky-300 aria-pressed:bg-sky-50 aria-pressed:text-sky-800 sm:h-8 sm:gap-1.5 sm:px-3 sm:text-[13px] dark:border-slate-700 dark:text-slate-300 dark:aria-pressed:border-sky-600 dark:aria-pressed:bg-sky-900/40 dark:aria-pressed:text-sky-200'
            onClick={() => props.onChange(status)}
          >
            {dot ? (
              <span
                aria-hidden
                className={cn(
                  'size-1.5 rounded-full max-[359px]:hidden sm:size-2',
                  dot
                )}
              />
            ) : null}
            {label}{' '}
            <span className='font-semibold tabular-nums'>
              {formatNumber(count)}
            </span>
          </Button>
        ))}
      </div>
      <div
        className='flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600 dark:text-slate-300'
        title={t('Based on user calls in the last hour')}
      >
        <History className='size-3.5' aria-hidden />
        {t('Last hour')} ·{' '}
        {t('{{minutes}} min per bar', { minutes: bucket_seconds / 60 })}
        <span>
          {t('Last updated')}{' '}
          {last_updated_at
            ? formatTimestampToDate(last_updated_at)
            : t('No data')}
        </span>
      </div>
    </section>
  )
}
