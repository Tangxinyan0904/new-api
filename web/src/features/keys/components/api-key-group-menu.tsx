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
import { Activity, Check, Database, History, Star, Timer } from 'lucide-react'
import { useMemo, useState, type Ref } from 'react'
import { useTranslation } from 'react-i18next'

import {
  GroupCategoryFilter,
  type GroupCategoryFilterValue,
} from '@/components/group-category-filter'
import { Badge } from '@/components/ui/badge'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import { Skeleton } from '@/components/ui/skeleton'
import {
  channelStatusQueryKeys,
  getUserGroupStatus,
} from '@/features/channel-status/api'
import {
  ChannelStatusIndicator,
  StatusTimelineBar,
} from '@/features/channel-status/components/status-summary'
import {
  rateColorStyle,
  rateTextClass,
} from '@/features/channel-status/lib/rate-color'
import {
  formatFirstTokenTime,
  formatStatusTimeRange,
} from '@/features/channel-status/lib/status-format'
import type { GroupStatusItem } from '@/features/channel-status/types'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber, formatPercent } from '@/lib/format'
import { categorizeApiKeyGroups } from '@/lib/group-pricing'
import { cn } from '@/lib/utils'
import { useAuthStore } from '@/stores/auth-store'

import type { ApiKeyGroupOption } from './api-key-group-combobox'
import {
  AUTO_GROUP_FRAME_CLASS_NAME,
  AutoGroupFlowBorder,
  GroupRatioBadge,
} from './auto-group-visuals'

import '@/styles/api-key-group-picker.css'

function GroupMetrics(props: { item: GroupStatusItem; timeRanges: string[] }) {
  const { t } = useTranslation()
  const item = props.item
  if (item.success_rate === null) return null
  const cache = item.cache_display_rate
  return (
    <span
      data-slot='group-metrics'
      className='text-muted-foreground grid min-w-0 items-center gap-2 text-xs leading-[19px] tabular-nums'
    >
      <span>
        <span className='inline-flex min-w-0 items-center gap-1'>
          <Activity aria-hidden />
          {t('Success rate')}
        </span>
        <b className={rateTextClass} style={rateColorStyle(item.success_rate)}>
          {formatPercent(item.success_rate)}
        </b>
      </span>
      <span>
        <span className='inline-flex min-w-0 items-center gap-1'>
          <Timer aria-hidden />
          {t('First token')}
        </span>
        <b className='text-foreground'>
          {formatFirstTokenTime(item.display_first_token_ms)}
        </b>
      </span>
      {item.cache_enabled && (
        <span>
          <span className='inline-flex min-w-0 items-center gap-1'>
            <Database aria-hidden />
            {t('Cache')}
          </span>
          <b
            className={cache !== null ? rateTextClass : undefined}
            style={rateColorStyle(cache)}
          >
            {cache === null ? '—' : formatPercent(cache)}
          </b>
        </span>
      )}
      {item.timeline.length > 0 && (
        <span
          role='img'
          aria-label={t('Success rate in the last hour')}
          className='group-picker-trend'
        >
          {item.timeline.map((rate, i) => (
            <StatusTimelineBar
              key={props.timeRanges[i]}
              rate={rate}
              label={`${props.timeRanges[i]} · ${rate === null ? t('No calls') : formatPercent(rate)}`}
            />
          ))}
        </span>
      )}
    </span>
  )
}

export function ApiKeyGroupMenu(props: {
  options: ApiKeyGroupOption[]
  value?: string
  searchInput: Ref<HTMLInputElement>
  shouldReduceMotion: boolean
  onSelect: (group: string) => void
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [searchValue, setSearchValue] = useState('')
  const [categoryFilter, setCategoryFilter] =
    useState<GroupCategoryFilterValue>('All')
  const userId = useAuthStore((state) => state.auth.user?.id)
  const groupName = useAuthStore((state) => state.auth.user?.group)
  // This menu mounts only while the popover is open. All keys share the same snapshot.
  const query = useQuery({
    queryKey: channelStatusQueryKeys.picker(userId, groupName),
    queryFn: getUserGroupStatus,
    enabled:
      !!userId &&
      props.options.some((option) => option.value && option.value !== 'auto'),
    staleTime: 60_000,
    refetchInterval: 60_000,
    retry: false,
    meta: { errorToast: false, redirectOnServerError: false },
  })
  const data = query.isError ? undefined : query.data
  // All groups use the same time buckets. Format them once per snapshot.
  const status = useMemo(() => {
    if (!data?.items.length) return
    const buckets =
      data.items.find((item) => item.timeline.length)?.timeline ?? []
    return {
      byGroup: new Map(data.items.map((item) => [item.group, item])),
      minutes: data.bucket_seconds / 60,
      timeRanges: buckets.map((_, i) =>
        formatStatusTimeRange(
          data.window_start + i * data.bucket_seconds,
          data.bucket_seconds
        )
      ),
    }
  }, [data])

  const matchingGroups = useMemo(() => {
    const search = searchValue.trim().toLowerCase()
    const filtered = search
      ? props.options.filter((option) => {
          const ratioText = String(option.ratio ?? '').toLowerCase()
          return (
            option.value.toLowerCase().includes(search) ||
            option.label.toLowerCase().includes(search) ||
            option.desc?.toLowerCase().includes(search) ||
            ratioText.includes(search)
          )
        })
      : props.options
    const auto = filtered.find((option) => option.value === 'auto')
    const categories = categorizeApiKeyGroups(
      filtered.filter((option) => option.value !== 'auto'),
      (option) => option.value,
      (option) => option.ratio
    )
    return auto ? [{ label: null, items: [auto] }, ...categories] : categories
  }, [props.options, searchValue])
  const visibleGroups =
    categoryFilter === 'All'
      ? matchingGroups
      : matchingGroups.filter((group) => group.label === categoryFilter)

  return (
    <Command
      lang={locale}
      shouldFilter={false}
      className='h-auto min-h-0 bg-transparent p-0 text-inherit'
    >
      <div className='group-picker-toolbar relative isolate flex shrink-0 items-center gap-3.5 px-2.5 py-2 @min-[460px]:px-3 @min-[460px]:pt-[11px]'>
        <CommandInput
          ref={props.searchInput}
          placeholder={t('Search...')}
          aria-label={t('Search groups by name or description')}
          value={searchValue}
          onValueChange={setSearchValue}
        />
        {status && (
          <span className='text-muted-foreground inline-flex shrink-0 items-center gap-1.5 text-xs font-medium whitespace-nowrap'>
            <History
              className='size-3.5 text-[var(--journal-gold,var(--primary))]'
              aria-hidden
            />
            {t('Last hour')}
            <span className='hidden @min-[460px]:inline'>
              ·{' '}
              {t('{{minutes}} min per bar', {
                minutes: formatNumber(status.minutes, locale),
              })}
            </span>
          </span>
        )}
      </div>
      <GroupCategoryFilter
        value={categoryFilter}
        onChange={setCategoryFilter}
      />
      <CommandList className='max-h-[442px] min-h-0 overscroll-contain px-[5px] pt-1 pb-1.5'>
        <CommandEmpty>{t('No group found.')}</CommandEmpty>
        {visibleGroups.map((group) => (
          <CommandGroup
            key={group.label ?? 'auto'}
            heading={group.label ? t(group.label) : undefined}
            className={cn(
              'overflow-visible p-0',
              categoryFilter !== 'All' && '[&_[cmdk-group-heading]]:sr-only'
            )}
          >
            {group.items.map((option) => {
              const auto = option.value === 'auto'
              const current = props.value === option.value
              const item = auto ? undefined : status?.byGroup.get(option.value)
              return (
                <CommandItem
                  key={option.value}
                  value={option.value}
                  data-current={current}
                  data-auto-group-effect={auto ? 'option' : undefined}
                  onSelect={() => props.onSelect(option.value)}
                  className={cn(
                    'group-picker-option cursor-pointer transition-colors',
                    auto && AUTO_GROUP_FRAME_CLASS_NAME
                  )}
                >
                  {auto && (
                    <AutoGroupFlowBorder
                      shouldReduceMotion={props.shouldReduceMotion}
                    />
                  )}
                  <span
                    aria-hidden
                    className={cn(
                      'group-picker-check grid size-4 place-items-center rounded-full',
                      !current && 'invisible'
                    )}
                  >
                    <Check className='size-[11px]' strokeWidth={3} />
                  </span>
                  <span className='flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1'>
                    <span className='text-sm leading-[21px] font-semibold wrap-anywhere whitespace-normal'>
                      {option.label}
                    </span>
                    {option.recommended && (
                      <Badge
                        variant='secondary'
                        className='group-picker-recommended'
                      >
                        <Star aria-hidden className='size-2.5 fill-current' />
                        {t('Recommended')}
                      </Badge>
                    )}
                    {item && (
                      <ChannelStatusIndicator status={item.status} size='sm' />
                    )}
                  </span>
                  <span className='group-picker-price'>
                    <GroupRatioBadge
                      ratio={option.ratio}
                      originalRatio={option.originalRatio}
                      isAuto={auto}
                      shouldReduceMotion={props.shouldReduceMotion}
                    />
                  </span>
                  {item && status && (
                    <GroupMetrics item={item} timeRanges={status.timeRanges} />
                  )}
                  {query.isLoading && !auto && (
                    <Skeleton
                      aria-hidden
                      className='col-start-2 -col-end-1 h-[19px] w-full rounded-md'
                    />
                  )}
                </CommandItem>
              )
            })}
          </CommandGroup>
        ))}
      </CommandList>
    </Command>
  )
}
