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
import { useQuery } from '@tanstack/react-query'
import { Activity, CircleAlert, Info, Settings2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { Progress } from '@/components/ui/progress'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import {
  formatNumber,
  formatPercent,
  formatTimestampToDate,
} from '@/lib/format'
import { cn } from '@/lib/utils'

import { channelStatusQueryKeys, getChannelStatusDetail } from '../api'
import { rateBarClass, rateTextClass, rateColorStyle } from '../lib/rate-color'
import {
  formatAverageDuration,
  formatCacheTokenSummary,
} from '../lib/status-format'
import type { ChannelModelStatus, ChannelStatusItem } from '../types'
import { MonitorBrand } from './monitor-brand'
import { MonitorRates } from './monitor-rates'
import { ChannelStatusIndicator } from './status-summary'

function LoggedCacheUsage({
  usage,
}: {
  usage: ChannelStatusItem | ChannelModelStatus
}) {
  const { t } = useTranslation()
  const rate = usage.cache_hit_rate
  if (rate === null) return null
  return (
    <p className='text-muted-foreground text-xs leading-relaxed [overflow-wrap:anywhere] tabular-nums'>
      {rate !== usage.cache_display_rate ? (
        <>
          {t('Logged cache hit rate')}{' '}
          <strong className={rateTextClass} style={rateColorStyle(rate)}>
            {formatPercent(rate)}
          </strong>{' '}
          ·{' '}
        </>
      ) : null}
      {formatCacheTokenSummary(t, usage)}
    </p>
  )
}

function ModelRow(props: { model: ChannelModelStatus; showCache: boolean }) {
  const { t } = useTranslation()
  const m = props.model
  const rate = m.cache_display_rate
  const tokens = props.showCache ? formatCacheTokenSummary(t, m) : undefined
  return (
    <div
      data-slot='model-status'
      className='min-w-0 space-y-2 border-b border-dashed border-slate-200 py-3.5 last:border-0 dark:border-slate-700'
    >
      <div className='flex items-center justify-between gap-2'>
        <span
          className='min-w-0 truncate text-[15.5px] font-bold'
          title={m.model}
        >
          {m.model}
        </span>
        <ChannelStatusIndicator status={m.status} />
      </div>
      <div className='flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-600 tabular-nums sm:gap-x-5 sm:text-[13px] dark:text-slate-300 [&_b]:font-semibold [&_b]:text-slate-800 dark:[&_b]:text-slate-100'>
        <span>
          {t('Success rate')}{' '}
          <strong
            className={cn('font-semibold', rateTextClass)}
            style={rateColorStyle(m.success_rate)}
          >
            {formatPercent(m.success_rate)}
          </strong>
        </span>
        <span>
          {t('Succeeded / failed')}{' '}
          <b>
            {formatNumber(m.success_count)} / {formatNumber(m.failure_count)}
          </b>
        </span>
        <span>
          {t('Average duration')}{' '}
          <b>{formatAverageDuration(m.average_duration_ms)}</b>
        </span>
      </div>
      {props.showCache ? (
        <div className='space-y-1'>
          <div className='flex items-center gap-3 text-xs text-slate-600 dark:text-slate-300'>
            <span>{t('Cache hit rate')}</span>
            {rate !== null ? (
              <Progress
                value={rate}
                style={rateColorStyle(rate)}
                aria-label={`${m.model} · ${t('Cache hit rate')}`}
                aria-description={tokens}
                title={tokens}
                className={cn(
                  'min-w-10 flex-1 [&_[data-slot=progress-indicator]]:rounded-full [&_[data-slot=progress-indicator]]:bg-current [&_[data-slot=progress-track]]:h-1.5 [&_[data-slot=progress-track]]:bg-slate-100 dark:[&_[data-slot=progress-track]]:bg-slate-800',
                  rateBarClass
                )}
              />
            ) : (
              <span className='flex-1' />
            )}
            <strong
              style={rateColorStyle(rate)}
              className={cn(
                'min-w-16 text-end text-[15px] leading-5 tabular-nums',
                rateTextClass
              )}
              title={
                m.cache_hit_rate === null
                  ? tokens
                  : `${t('Logged cache hit rate')} ${formatPercent(m.cache_hit_rate)} · ${tokens}`
              }
            >
              {rate === null ? '—' : formatPercent(rate)}
            </strong>
          </div>
          <LoggedCacheUsage usage={m} />
        </div>
      ) : null}
    </div>
  )
}

function DetailsLoading() {
  return (
    <div className='space-y-3 p-4'>
      {Array.from({ length: 3 }, (_, index) => (
        <Skeleton key={index} className='h-28 w-full' />
      ))}
    </div>
  )
}

export function MonitorStatusDetails(props: {
  monitorId: number | null
  onCacheSettings?: (monitor: ChannelStatusItem) => void
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useTranslation()
  const monitorId = props.monitorId ?? 0
  const detailQuery = useQuery({
    queryKey: channelStatusQueryKeys.detail(monitorId),
    queryFn: () => getChannelStatusDetail(monitorId),
    enabled: props.open && monitorId > 0,
  })
  const monitor = detailQuery.data?.monitor

  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange}>
      <SheetContent className='w-full gap-0 text-slate-800 shadow-xl sm:max-w-[620px] dark:text-slate-100'>
        <SheetHeader className='border-b border-dashed border-[#ffcbd9] px-4 py-5 pe-14 sm:ps-6 dark:border-slate-700'>
          <SheetTitle className='flex items-center gap-2.5 text-xl font-bold'>
            {monitor ? (
              <>
                <MonitorBrand name={monitor.public_name} />
                <span
                  data-slot='monitor-detail-name'
                  className='min-w-0 truncate'
                  title={monitor.public_name}
                  style={
                    monitor.name_color
                      ? { color: monitor.name_color }
                      : undefined
                  }
                >
                  {monitor.public_name}
                </span>
                <ChannelStatusIndicator status={monitor.status} />
              </>
            ) : (
              t('Channel details')
            )}
          </SheetTitle>
          <SheetDescription className='text-xs sm:ps-12'>
            {t('Last hour')}
            {detailQuery.data
              ? ` · ${t('Last updated')} ${formatTimestampToDate(
                  detailQuery.data.last_updated_at
                )}`
              : null}
          </SheetDescription>
        </SheetHeader>
        <div className='min-h-0 flex-1 overflow-auto'>
          {detailQuery.isLoading ? <DetailsLoading /> : null}
          {detailQuery.isError && !detailQuery.data ? (
            <Empty className='min-h-72'>
              <EmptyHeader>
                <EmptyMedia variant='icon'>
                  <CircleAlert aria-hidden='true' />
                </EmptyMedia>
                <EmptyTitle>{t('Channel details unavailable')}</EmptyTitle>
                <EmptyDescription>
                  {t('Try refreshing the channel status page.')}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : null}
          {detailQuery.data && monitor ? (
            <div className='px-4 py-4 sm:px-6 sm:py-5'>
              <section className='@container rounded-2xl border border-pink-100 bg-linear-to-br from-pink-50/80 to-sky-50 px-3 sm:px-5 dark:border-slate-700 dark:from-pink-950/20 dark:to-sky-950/40'>
                <MonitorRates monitor={monitor} />
                {monitor.cache_enabled && monitor.cache_hit_rate !== null ? (
                  <div className='-mt-1 pb-3'>
                    <LoggedCacheUsage usage={monitor} />
                  </div>
                ) : null}
                <div className='grid grid-cols-2 gap-2 border-t border-dashed py-3 text-xs text-slate-600 tabular-nums sm:flex sm:flex-wrap sm:justify-between sm:text-[13px] dark:text-slate-300 [&_b]:font-semibold [&_b]:text-slate-800 dark:[&_b]:text-slate-100'>
                  <span>
                    {t('Total requests')}{' '}
                    <b>
                      {formatNumber(
                        monitor.success_count + monitor.failure_count
                      )}
                    </b>
                  </span>
                  <span>
                    {t('Success')} <b>{formatNumber(monitor.success_count)}</b>
                  </span>
                  <span>
                    {t('Failed')} <b>{formatNumber(monitor.failure_count)}</b>
                  </span>
                  {monitor.cache_enabled ? (
                    <span>
                      {t('Average duration')}{' '}
                      <b>
                        {formatAverageDuration(monitor.average_duration_ms)}
                      </b>
                    </span>
                  ) : null}
                </div>
              </section>
              <div className='mt-4 flex flex-wrap items-center justify-between gap-2'>
                <h3 className='text-[17px] font-bold'>
                  {t('Model breakdown')}{' '}
                  <span className='text-sm text-slate-500 dark:text-slate-300'>
                    {formatNumber(detailQuery.data.models.length)}
                  </span>
                </h3>
                {props.onCacheSettings && monitor.group !== undefined ? (
                  <Button
                    type='button'
                    size='sm'
                    variant='ghost'
                    className='text-sky-700 dark:text-sky-300'
                    onClick={() => props.onCacheSettings?.(monitor)}
                  >
                    <Settings2 aria-hidden />
                    {t('Cache settings')}
                  </Button>
                ) : null}
              </div>
              <div>
                {detailQuery.data.models.map((model) => (
                  <ModelRow
                    key={model.model}
                    model={model}
                    showCache={monitor.cache_enabled}
                  />
                ))}
              </div>
              {monitor.cache_enabled && detailQuery.data.models.length > 0 ? (
                <aside className='mt-1 flex items-start gap-2 rounded-2xl bg-sky-50/80 px-4 py-3 text-xs leading-relaxed text-slate-600 dark:bg-sky-950/40 dark:text-slate-300'>
                  <Info
                    aria-hidden
                    className='mt-0.5 size-4 shrink-0 text-sky-600 dark:text-sky-300'
                  />
                  <div>
                    <p>
                      {t(
                        'Cache hit rate is cached input tokens divided by total input tokens.'
                      )}
                    </p>
                    {monitor.cache_compensation !== undefined &&
                    monitor.cache_display_cap !== undefined &&
                    (monitor.cache_compensation > 0 ||
                      monitor.cache_display_cap < 100) ? (
                      <p>
                        {t('Cache compensation')} +
                        {formatNumber(monitor.cache_compensation)}{' '}
                        {t('percentage points')} · {t('Display cap')}{' '}
                        {formatPercent(monitor.cache_display_cap)}
                      </p>
                    ) : null}
                    {detailQuery.data.models.some(
                      (row) =>
                        row.cache_display_rate !== null &&
                        row.cache_display_rate !== row.cache_hit_rate
                    ) ? (
                      <p>
                        {t(
                          'Model cache hit rates include the group adjustment.'
                        )}
                      </p>
                    ) : null}
                  </div>
                </aside>
              ) : null}
              {detailQuery.data.models.length === 0 ? (
                <Empty className='min-h-64'>
                  <EmptyHeader>
                    <EmptyMedia variant='icon'>
                      <Activity aria-hidden='true' />
                    </EmptyMedia>
                    <EmptyTitle>{t('No calls in the last hour')}</EmptyTitle>
                  </EmptyHeader>
                </Empty>
              ) : null}
            </div>
          ) : null}
        </div>
      </SheetContent>
    </Sheet>
  )
}
