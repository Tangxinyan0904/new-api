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
import { Database } from 'lucide-react'
import { useId, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  StaticDataTable,
  type StaticDataTableColumn,
} from '@/components/data-table'
import { Dialog } from '@/components/dialog'
import { ErrorState } from '@/components/error-state'
import { GroupBadge } from '@/components/group-badge'
import { GroupSelector } from '@/components/model-group-selector'
import { Button } from '@/components/ui/button'
import { getModelGroupCache } from '@/features/dashboard/api'
import {
  StatStrip,
  type StatStripItem,
} from '@/features/dashboard/components/ui/stat-strip'
import { MODEL_STAT_TONES } from '@/features/dashboard/constants'
import {
  buildQueryParams,
  getDefaultDays,
  modelCacheHitRate,
} from '@/features/dashboard/lib'
import type {
  DashboardFilters,
  ModelGroupCache,
} from '@/features/dashboard/types'
import { toIntlLocale } from '@/i18n/languages'
import { formatCompactNumber, formatNumber, formatPercent } from '@/lib/format'
import { computeTimeRange } from '@/lib/time'
import { useAuthStore } from '@/stores/auth-store'

const groupCacheColumns = [
  'grid-cols-2 sm:grid-cols-1',
  'grid-cols-2',
  'grid-cols-2 sm:grid-cols-3',
  'grid-cols-2 sm:grid-cols-4',
  'grid-cols-2 sm:grid-cols-3 lg:grid-cols-5',
]

function cachePercentage(row: ModelGroupCache) {
  const rate = modelCacheHitRate({
    inputTokens: row.input_tokens,
    cacheTokens: row.cache_read_tokens,
  })
  return rate == null ? '—' : formatPercent(rate)
}

function cacheRowKey(row: ModelGroupCache) {
  return JSON.stringify([row.use_group, row.model_name])
}

export function ModelGroupCacheCard({
  filters,
  isAdmin,
}: {
  filters: DashboardFilters
  isAdmin: boolean
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const headingId = useId()
  const userID = useAuthStore((state) => state.auth.user?.id)
  const [selection, setSelection] = useState('all')
  const cache = useQuery({
    queryKey: ['dashboard', 'model-group-cache', userID, isAdmin, filters],
    queryFn: ({ signal }) => {
      const range = computeTimeRange(
        getDefaultDays(filters.time_granularity),
        filters.start_timestamp,
        filters.end_timestamp
      )
      return getModelGroupCache(
        buildQueryParams(range, filters),
        isAdmin,
        signal
      )
    },
    meta: { errorToast: false, redirectOnServerError: false },
  })
  const groups = useMemo(
    () => [
      { label: t('All Groups'), value: 'all' },
      ...Array.from(
        new Set(cache.data?.map((row) => row.use_group)),
        (group) => ({ label: group, value: `group/${group}` })
      ),
    ],
    [cache.data, t]
  )
  const selected =
    groups.find((group) => group.value === selection) ?? groups[0]
  const rows =
    selected.value === 'all'
      ? (cache.data ?? [])
      : (cache.data?.filter((row) => row.use_group === selected.label) ?? [])
  const columns: StaticDataTableColumn<ModelGroupCache>[] = [
    {
      id: 'group',
      header: t('Group'),
      cell: (row) => <GroupBadge group={row.use_group} copyable={false} />,
    },
    {
      id: 'model',
      header: t('Model'),
      cell: (row) => (
        <span className='font-medium break-all'>
          {row.model_name || t('Unknown model')}
        </span>
      ),
    },
    {
      id: 'rate',
      header: t('Cache hit rate'),
      className: 'text-end',
      cellClassName: 'text-end font-semibold tabular-nums',
      cell: cachePercentage,
    },
    {
      id: 'read',
      header: t('Cache Read'),
      className: 'text-end',
      cellClassName: 'text-end tabular-nums',
      cell: (row) => formatNumber(row.cache_read_tokens, locale),
    },
    {
      id: 'input',
      header: t('Total input tokens'),
      className: 'text-end',
      cellClassName: 'text-end tabular-nums',
      cell: (row) => formatNumber(row.input_tokens, locale),
    },
  ]
  const items: StatStripItem[] = cache.isPending
    ? MODEL_STAT_TONES.map((tone) => ({
        key: tone,
        title: '',
        value: '',
        description: '',
        icon: Database,
        iconTone: tone,
        loading: true,
      }))
    : rows.slice(0, MODEL_STAT_TONES.length).map((row, index) => ({
        key: cacheRowKey(row),
        title: row.model_name || t('Unknown model'),
        value: cachePercentage(row),
        description: row.use_group,
        detail: t('Cached {{cached}} / {{total}} input tokens', {
          cached: formatCompactNumber(row.cache_read_tokens, locale),
          total: formatCompactNumber(row.input_tokens, locale),
        }),
        fullValue: t(
          '{{cached}} of {{total}} input tokens served from cache.',
          {
            cached: formatNumber(row.cache_read_tokens, locale),
            total: formatNumber(row.input_tokens, locale),
          }
        ),
        icon: Database,
        iconTone: MODEL_STAT_TONES[index],
      }))
  return (
    <section
      className='overflow-hidden rounded-lg border'
      aria-labelledby={headingId}
    >
      <div className='flex flex-wrap items-center justify-between gap-2 border-b px-2.5 py-1 sm:px-5 sm:py-1.5'>
        <h2 id={headingId} className='text-sm font-semibold'>
          {t('Model cache hit rates by group')}
        </h2>
        <div className='flex min-w-0 flex-wrap items-center gap-2'>
          <GroupSelector
            selectedGroup={selected.value}
            groups={groups}
            onGroupChange={setSelection}
            disabled={groups.length < 2}
            className='w-auto max-w-36 px-2 sm:max-w-64 [&>span]:block'
          />
          <Dialog
            title={t('Model cache hit rates by group')}
            contentClassName='sm:max-w-4xl'
            description={t(
              'Cached input tokens divided by total input tokens for each group and model in the selected time range.'
            )}
            trigger={
              <Button
                variant='ghost'
                size='sm'
                disabled={!rows.length || cache.isError}
              >
                {t('View all')}
              </Button>
            }
          >
            <StaticDataTable
              columns={columns}
              data={rows}
              getRowKey={cacheRowKey}
            />
          </Dialog>
        </div>
      </div>
      {cache.isError && <ErrorState onRetry={() => void cache.refetch()} />}
      {!cache.isError && !cache.isPending && rows.length === 0 && (
        <p className='text-muted-foreground px-5 py-6 text-center text-sm'>
          {t('No data')}
        </p>
      )}
      {!cache.isError && items.length > 0 && (
        <StatStrip
          items={items}
          columnsClassName={groupCacheColumns[items.length - 1]}
          alwaysShowDescription
          preserveTitleCase
        />
      )}
    </section>
  )
}
