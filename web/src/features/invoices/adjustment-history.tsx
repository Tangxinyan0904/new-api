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
import type { ColumnDef, PaginationState } from '@tanstack/react-table'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { DataTablePage, useDataTable } from '@/components/data-table'
import { ErrorState } from '@/components/error-state'
import { toIntlLocale } from '@/i18n/languages'
import { api } from '@/lib/api'
import { formatTimestamp } from '@/lib/format'
import { requireServerSuccess } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import type { InvoiceSummary } from './api'
import { formatInvoiceAmount } from './form'
import { InvoiceAllowance } from './invoice-allowance'

interface Adjustment {
  id: number
  admin_id: number
  amount_cents: number
  kind: 'manual_credit' | 'correction'
  note: string
  created_at: number
}
export function AdjustmentHistory(props: { userId: number }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const currentId = useAuthStore((s) => s.auth.user?.id)
  const [pagination, setPagination] = useState<PaginationState>({
    pageIndex: 0,
    pageSize: 10,
  })
  const query = useQuery({
    queryKey: ['invoices', 'adjustments', currentId, props.userId, pagination],
    queryFn: async () => {
      const res = await api.get<{
        success: boolean
        data: { total: number; items: Adjustment[] }
      }>(
        `/api/invoice/admin/adjustments?user_id=${props.userId}&p=${pagination.pageIndex + 1}&page_size=${pagination.pageSize}`
      )
      return requireServerSuccess(res.data).data
    },
  })
  const summary = useQuery({
    queryKey: ['invoices', 'staff-summary', currentId, props.userId],
    queryFn: async () => {
      const res = await api.get<{ success: boolean; data: InvoiceSummary }>(
        `/api/invoice/admin/summary?user_id=${props.userId}`
      )
      return requireServerSuccess(res.data).data
    },
  })
  const columns = useMemo<ColumnDef<Adjustment>[]>(
    () => [
      {
        accessorKey: 'amount_cents',
        header: t('Adjustment amount (CNY)'),
        meta: { mobileTitle: true },
        cell: ({ row }) =>
          formatInvoiceAmount(row.original.amount_cents, locale),
      },
      {
        accessorKey: 'kind',
        header: t('Type'),
        cell: ({ row }) =>
          row.original.kind === 'manual_credit' ? (
            <span>
              {t('Admin credits')}{' '}
              <small className='text-muted-foreground'>
                ({t('Top-up eligibility')})
              </small>
            </span>
          ) : (
            t('Manual adjustment')
          ),
      },
      {
        accessorKey: 'created_at',
        header: t('Date'),
        cell: ({ row }) => formatTimestamp(row.original.created_at),
      },
      { accessorKey: 'admin_id', header: t('Admin ID') },
      {
        accessorKey: 'note',
        header: t('Reason'),
        cell: ({ row }) => (
          <span className='break-words whitespace-pre-wrap'>
            {row.original.note}
          </span>
        ),
      },
    ],
    [locale, t]
  )
  const { table } = useDataTable({
    columns,
    data: query.data?.items ?? [],
    manualPagination: true,
    enableSorting: false,
    pagination,
    onPaginationChange: setPagination,
    totalCount: query.data?.total ?? 0,
  })
  if (summary.isError) {
    return <ErrorState onRetry={() => void summary.refetch()} />
  }
  return query.isError ? (
    <ErrorState onRetry={() => void query.refetch()} />
  ) : (
    <div className='space-y-3'>
      {summary.data && <InvoiceAllowance summary={summary.data} compact />}
      <DataTablePage
        fixedHeight={false}
        toolbarProps={null}
        table={table}
        columns={columns}
        isLoading={query.isPending}
        emptyTitle={t('No invoice adjustments')}
        emptyDescription={t(
          'Credits and corrections for this user will appear here.'
        )}
      />
    </div>
  )
}
