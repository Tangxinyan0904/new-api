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

import {
  GroupCategoryFilter,
  type GroupCategoryFilterValue,
} from '@/components/group-category-filter'
import { StatusBadge, type StatusVariant } from '@/components/status-badge'
import { formatTimestampToDate } from '@/lib/format'
import { cn } from '@/lib/utils'

import { rateBarClass, rateColorStyle } from '../lib/rate-color'
import type { ChannelStatus, ChannelStatusResponse } from '../types'

export function StatusTimelineBar(props: {
  rate: number | null
  label: string
  status?: ChannelStatus
}) {
  return (
    <span
      data-slot='timeline-point'
      data-status={props.status}
      className={cn(
        'h-2.5 min-w-0 flex-1 rounded-[3px] transition-transform hover:scale-y-125',
        props.rate === null
          ? 'bg-slate-200 dark:bg-slate-700'
          : cn('bg-current', rateBarClass)
      )}
      style={rateColorStyle(props.rate)}
      title={props.label}
      aria-label={props.label}
    />
  )
}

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

export function StatusSummary(props: {
  data: ChannelStatusResponse
  value: GroupCategoryFilterValue
  counts: ReadonlyMap<GroupCategoryFilterValue, number>
  onChange: (filter: GroupCategoryFilterValue) => void
}) {
  const { t } = useTranslation()
  const { bucket_seconds, last_updated_at } = props.data
  return (
    <section
      aria-label={t('Channel status summary')}
      className='flex flex-wrap items-center justify-between gap-x-4 gap-y-3'
    >
      <GroupCategoryFilter
        value={props.value}
        counts={props.counts}
        onChange={props.onChange}
      />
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
