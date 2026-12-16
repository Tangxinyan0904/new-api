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
import type {
  ColumnDef,
  ColumnFiltersState,
  PaginationState,
} from '@tanstack/react-table'
import { RefreshCw } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { DataTablePage, useDataTable } from '@/components/data-table'
import { ErrorState } from '@/components/error-state'
import { StatusBadge, type StatusVariant } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import { formatTimestamp } from '@/lib/format'
import { useAuthStore } from '@/stores/auth-store'

import {
  listActivityRewards,
  type ActivityReward,
  type ReviewStatus,
} from '../api'
import { formatActivityQuota } from '../rewards'
import { activityDateTime } from '../schedule'
import { ActivityReviewActions } from './activity-review-actions'

const statusTones: Record<ActivityReward['status'], StatusVariant> = {
  earned: 'info',
  pending: 'warning',
  approved: 'success',
  returned: 'neutral',
  voided: 'danger',
}
const reviewStatuses: ReviewStatus[] = [
  'pending',
  'approved',
  'returned',
  'voided',
]

export function ActivityRewardTable(props: { review?: boolean }) {
  const { t } = useTranslation()
  const userId = useAuthStore((s) => s.auth.user?.id)
  const review = !!props.review
  const [pagination, setPagination] = useState<PaginationState>({
    pageIndex: 0,
    pageSize: review ? 20 : 10,
  })
  const [filters, setFilters] = useState<ColumnFiltersState>(
    review ? [{ id: 'status', value: ['pending'] }] : []
  )
  const selected = filters.find((f) => f.id === 'status')?.value
  const status = Array.isArray(selected) ? String(selected[0] ?? '') : ''
  const query = useQuery({
    queryKey: [
      'activity-rewards',
      review ? 'requests' : 'history',
      userId,
      pagination,
      status,
    ],
    queryFn: ({ signal }) =>
      listActivityRewards(
        review,
        pagination.pageIndex + 1,
        pagination.pageSize,
        status,
        signal
      ),
    enabled: userId != null,
    staleTime: 0,
    refetchOnWindowFocus: 'always',
  })
  const labels = useMemo(
    () => ({
      earned: t('Earned'),
      pending: t('Pending approval'),
      approved: t('Approved'),
      returned: t('Rejected and returned'),
      voided: t('Rejected and voided'),
    }),
    [t]
  )
  const columns = useMemo<ColumnDef<ActivityReward>[]>(() => {
    const cols: ColumnDef<ActivityReward>[] = []
    if (review) {
      cols.push(
        {
          accessorKey: 'id',
          header: t('ID'),
          size: 70,
          cell: ({ row }) => `#${row.original.id}`,
        },
        {
          accessorKey: 'username',
          header: t('Applicant'),
          meta: { mobileTitle: true },
          size: 160,
          cell: ({ row }) => (
            <div className='min-w-24 break-all'>
              <div className='font-medium'>
                {row.original.display_name || row.original.username}
              </div>
              <span className='text-muted-foreground text-xs'>
                ID {row.original.user_id}
              </span>
            </div>
          ),
        },
        {
          accessorKey: 'wheel_quota',
          header: t('Wheel winnings'),
          size: 125,
          cell: ({ row }) => formatActivityQuota(row.original.wheel_quota),
        },
        {
          accessorKey: 'cashback_quota',
          header: t('Usage cashback'),
          size: 125,
          cell: ({ row }) => formatActivityQuota(row.original.cashback_quota),
        }
      )
    } else {
      cols.push({
        accessorKey: 'kind',
        header: t('Source'),
        meta: { mobileTitle: true },
        size: 175,
        cell: ({ row }) => {
          const item = row.original
          if (item.kind === 'wheel') {
            return t('Wheel draw #{{id}}', { id: item.source_id })
          }
          if (item.kind === 'cashback') {
            return (
              <span>
                {t('Usage cashback')} ·{' '}
                {activityDateTime(item.source_id).slice(0, 10)}
              </span>
            )
          }
          return (
            <div>
              {t('Activity transfer #{{id}}', { id: item.id })}
              <div className='text-muted-foreground mt-1 text-xs'>
                {t('Wheel winnings')} {formatActivityQuota(item.wheel_quota)} ·{' '}
                {t('Usage cashback')} {formatActivityQuota(item.cashback_quota)}
              </div>
            </div>
          )
        },
      })
    }
    cols.push(
      {
        id: 'amount',
        header: t('Amount'),
        size: 125,
        meta: { mobileBadge: true },
        cell: ({ row }) => (
          <span className='font-semibold tabular-nums'>
            {formatActivityQuota(
              row.original.wheel_quota + row.original.cashback_quota
            )}
          </span>
        ),
      },
      {
        accessorKey: 'status',
        header: t('Status'),
        size: 144,
        cell: ({ row }) => (
          <div>
            <StatusBadge
              label={labels[row.original.status]}
              variant={statusTones[row.original.status]}
              copyable={false}
            />
            {row.original.reason && (
              <div className='text-muted-foreground mt-1 max-w-52 text-xs break-words whitespace-pre-wrap'>
                <span className='sr-only'>{t('Rejection reason')} </span>
                {row.original.reason}
              </div>
            )}
          </div>
        ),
      },
      {
        accessorKey: 'created_at',
        header: t('Created'),
        size: 162,
        cell: ({ row }) => formatTimestamp(row.original.created_at),
      }
    )
    if (!review || status !== 'pending') {
      cols.push({
        accessorKey: 'reviewed_at',
        header: t('Reviewed at'),
        size: 162,
        cell: ({ row }) => {
          const item = row.original
          return item.reviewed_at ? (
            <div>
              {formatTimestamp(item.reviewed_at)}
              {review && item.reviewed_by && (
                <div className='text-muted-foreground text-xs'>
                  {t('Admin ID')} {item.reviewed_by}
                </div>
              )}
            </div>
          ) : (
            '—'
          )
        },
      })
    }
    if (review && (!status || status === 'pending')) {
      cols.push({
        id: 'actions',
        header: t('Actions'),
        size: 180,
        meta: { pinned: 'right' },
        cell: ({ row }) => (
          <ActivityReviewActions key={row.original.id} record={row.original} />
        ),
      })
    }
    return cols
  }, [review, status, t, labels])

  const { table } = useDataTable({
    data: query.data?.items ?? [],
    columns,
    manualPagination: true,
    manualFiltering: true,
    getRowId: (item) => String(item.id),
    enableSorting: false,
    totalCount: query.data?.total ?? 0,
    pagination,
    onPaginationChange: setPagination,
    columnFilters: filters,
    onColumnFiltersChange: (next) => {
      setFilters(next)
      setPagination((p) => ({ ...p, pageIndex: 0 }))
    },
    ensurePageInRange: (count) => {
      if (query.data && pagination.pageIndex >= Math.max(1, count)) {
        setPagination((p) => ({ ...p, pageIndex: Math.max(0, count - 1) }))
      }
    },
  })
  if (query.isError) return <ErrorState onRetry={() => void query.refetch()} />
  return (
    <DataTablePage
      table={table}
      columns={columns}
      isLoading={query.isPending}
      isFetching={query.isFetching}
      applyHeaderSize
      fixedHeight={false}
      paginationInFooter={false}
      compactPagination={!review}
      emptyTitle={
        review
          ? t('No activity transfer requests')
          : t('No activity credit records yet')
      }
      toolbarProps={
        review
          ? {
              customSearch: null,
              preActions: (
                <Button
                  size='sm'
                  variant='outline'
                  disabled={query.isFetching}
                  onClick={() => void query.refetch()}
                >
                  <RefreshCw aria-hidden='true' />
                  {t('Refresh')}
                </Button>
              ),
              filters: [
                {
                  columnId: 'status',
                  title: t('Status'),
                  singleSelect: true,
                  options: reviewStatuses.map((value) => ({
                    value,
                    label: labels[value],
                  })),
                },
              ],
            }
          : null
      }
    />
  )
}
