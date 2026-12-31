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
import { useMutation, useQuery } from '@tanstack/react-query'
import type { ColumnDef, PaginationState } from '@tanstack/react-table'
import { ChevronDown, Download, History, RefreshCw } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { DataTablePage, useDataTable } from '@/components/data-table'
import { Dialog } from '@/components/dialog'
import { ErrorState } from '@/components/error-state'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { TitledCard } from '@/components/ui/titled-card'
import { toIntlLocale } from '@/i18n/languages'
import { formatTimestamp } from '@/lib/format'
import { useAuthStore } from '@/stores/auth-store'

import {
  type Audience,
  type Invoice,
  type InvoiceStatus,
  getInvoicePage,
  statuses,
  downloadInvoiceFile,
} from './api'
import { formatInvoiceAmount, statusLabel } from './form'
import { StaffReview } from './staff-actions'

function StatusBadge(props: { status: InvoiceStatus }) {
  const { t } = useTranslation()
  const variants = {
    pending: 'outline',
    processing: 'warning',
    issued: 'secondary',
    rejected: 'destructive',
  } as const
  return (
    <Badge variant={variants[props.status]}>
      {statusLabel(props.status, t)}
    </Badge>
  )
}
function DownloadButton(props: {
  audience: Audience
  invoice: Invoice
  file: Invoice['attachments'][number]
  compact?: boolean
}) {
  const { t } = useTranslation()
  const download = useMutation({
    mutationFn: () =>
      downloadInvoiceFile(props.audience, props.invoice.id, props.file),
  })
  return (
    <Button
      type='button'
      variant='outline'
      size='sm'
      className='max-w-full'
      disabled={download.isPending}
      onClick={() => download.mutate()}
    >
      <Download aria-hidden />
      <span className='truncate'>
        {props.compact ? t('Download invoice') : props.file.name}
      </span>
    </Button>
  )
}
function FeeRecord(props: { invoice: Invoice }) {
  const { t, i18n } = useTranslation()
  const cents = props.invoice.fee_cents
  if (!cents || cents <= 0) return null
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  return (
    <div className='text-muted-foreground flex flex-wrap gap-1 text-xs'>
      <span>
        {props.invoice.status === 'rejected'
          ? t('Invoice fee refunded')
          : t('Invoice fee')}
      </span>
      <span className='font-medium tabular-nums'>
        {formatInvoiceAmount(cents, locale)}
      </span>
    </div>
  )
}

function InvoiceDetail(props: {
  invoice: Invoice
  audience: Audience
  canWrite?: boolean
  onClose: () => void
}) {
  const { t, i18n } = useTranslation()
  const item = props.invoice
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose()
      }}
      title={t('Invoice application #{{id}}', { id: item.id })}
      bodyClassName='space-y-4'
    >
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <strong className='text-2xl tabular-nums'>
          {formatInvoiceAmount(item.amount_cents, locale)}
        </strong>
        <StatusBadge status={item.status} />
      </div>
      <FeeRecord invoice={item} />
      <dl className='grid gap-3 text-sm sm:grid-cols-2'>
        {[
          [t('Requested issue date'), item.expected_date],
          [t('Submitted at'), formatTimestamp(item.created_at)],
          [t('Updated at'), formatTimestamp(item.updated_at)],
          [t('Contact method'), item.contact],
        ].map(([label, value]) => (
          <div key={label} className='min-w-0'>
            <dt className='text-muted-foreground text-xs'>{label}</dt>
            <dd className='break-words'>{value}</dd>
          </div>
        ))}
      </dl>
      <div>
        <p className='text-muted-foreground text-xs'>
          {t('Invoice title and details')}
        </p>
        <p className='mt-1 text-sm break-words whitespace-pre-wrap'>
          {item.details}
        </p>
      </div>
      {item.accepted_agreement && (
        <Collapsible className='rounded-lg border'>
          <CollapsibleTrigger
            render={
              <Button
                type='button'
                variant='ghost'
                className='w-full justify-between gap-2'
              />
            }
          >
            {t('Agreement accepted at submission')}
            <ChevronDown aria-hidden />
          </CollapsibleTrigger>
          <CollapsibleContent className='text-muted-foreground p-3 pt-1 text-sm leading-6 wrap-anywhere whitespace-pre-wrap'>
            {item.accepted_agreement}
          </CollapsibleContent>
        </Collapsible>
      )}
      {item.note && (
        <div className='rounded-lg border p-3'>
          <p className='text-muted-foreground text-xs'>{t('Review note')}</p>
          <p className='text-sm break-words whitespace-pre-wrap'>{item.note}</p>
        </div>
      )}
      {(['support', 'receipt'] as const).map((kind) => {
        const matching = (item.attachments ?? []).filter((f) => f.kind === kind)
        return (
          matching.length > 0 && (
            <div key={kind}>
              <p className='text-muted-foreground mb-1 text-xs'>
                {kind === 'support'
                  ? t('Supporting images')
                  : t('Issued invoice')}
              </p>
              <div className='flex flex-wrap gap-2'>
                {matching.map((file) => (
                  <DownloadButton
                    key={file.id}
                    audience={props.audience}
                    invoice={item}
                    file={file}
                  />
                ))}
              </div>
            </div>
          )
        )
      })}
      {props.canWrite &&
        (item.status === 'pending' || item.status === 'processing') && (
          <StaffReview invoice={item} onDone={props.onClose} />
        )}
    </Dialog>
  )
}
export function InvoiceHistory(props: {
  audience: Audience
  canWrite?: boolean
  onRefresh?: () => void
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const id = useAuthStore((s) => s.auth.user?.id)
  const [status, setStatus] = useState('')
  const [pagination, setPagination] = useState<PaginationState>({
    pageIndex: 0,
    pageSize: 10,
  })
  const [selected, setSelected] = useState<number>()
  const query = useQuery({
    queryKey: ['invoices', 'list', id, props.audience, status, pagination],
    queryFn: () =>
      getInvoicePage(
        props.audience,
        pagination.pageIndex + 1,
        pagination.pageSize,
        status
      ),
  })
  const columns = useMemo<ColumnDef<Invoice>[]>(
    () => [
      {
        accessorKey: 'id',
        header: t('ID'),
        meta: { mobileTitle: true },
        cell: ({ row }) => (
          <Button
            size='xs'
            variant='link'
            onClick={() => setSelected(row.original.id)}
          >
            #{row.original.id}
          </Button>
        ),
      },
      ...(props.audience === 'admin'
        ? [{ accessorKey: 'user_id', header: t('User ID') }]
        : []),
      {
        accessorKey: 'amount_cents',
        header: t('Invoice amount (CNY)'),
        cell: ({ row }) => (
          <div className='space-y-1'>
            <span>
              {formatInvoiceAmount(row.original.amount_cents, locale)}
            </span>
            <FeeRecord invoice={row.original} />
          </div>
        ),
      },
      { accessorKey: 'expected_date', header: t('Requested issue date') },
      {
        accessorKey: 'created_at',
        header: t('Submitted at'),
        cell: ({ row }) => formatTimestamp(row.original.created_at),
      },
      {
        accessorKey: 'status',
        header: t('Status'),
        meta: { mobileBadge: true },
        cell: ({ row }) => <StatusBadge status={row.original.status} />,
      },
      {
        id: 'actions',
        header: t('Actions'),
        cell: ({ row }) => {
          const item = row.original
          const receipt = item.attachments?.find((f) => f.kind === 'receipt')
          return (
            <div className='flex flex-wrap gap-1'>
              <Button
                variant='outline'
                size='sm'
                onClick={() => setSelected(item.id)}
              >
                {t('View details')}
              </Button>
              {receipt && (
                <DownloadButton
                  audience={props.audience}
                  invoice={item}
                  file={receipt}
                  compact
                />
              )}
            </div>
          )
        },
      },
    ],
    [locale, props.audience, t]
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
  const selectedItem = query.data?.items?.find((item) => item.id === selected)
  return (
    <TitledCard
      disableHoverEffect
      title={
        <>
          {t('Application history')}{' '}
          {query.data && <Badge variant='secondary'>{query.data.total}</Badge>}
        </>
      }
      icon={<History aria-hidden />}
      action={
        <div className='flex flex-wrap gap-2'>
          {props.audience === 'admin' && (
            <NativeSelect
              aria-label={t('Status')}
              value={status}
              onChange={(e) => {
                setStatus(e.target.value)
                setPagination({ ...pagination, pageIndex: 0 })
              }}
            >
              <NativeSelectOption value=''>
                {t('All statuses')}
              </NativeSelectOption>
              {statuses.map((s) => (
                <NativeSelectOption key={s} value={s}>
                  {statusLabel(s, t)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          )}
          <Button
            size='sm'
            variant='outline'
            disabled={query.isFetching}
            onClick={() => {
              void query.refetch()
              props.onRefresh?.()
            }}
          >
            <RefreshCw aria-hidden />
            {t('Refresh')}
          </Button>
        </div>
      }
    >
      {query.isError ? (
        <ErrorState onRetry={() => void query.refetch()} />
      ) : (
        <DataTablePage
          fixedHeight={false}
          toolbarProps={null}
          table={table}
          columns={columns}
          isLoading={query.isPending}
          isFetching={query.isFetching}
          emptyTitle={t('No invoice applications')}
          emptyDescription={t(
            'Applications matching your selection will appear here.'
          )}
        />
      )}
      {selectedItem && (
        <InvoiceDetail
          key={selectedItem.id}
          audience={props.audience}
          invoice={selectedItem}
          canWrite={props.canWrite}
          onClose={() => setSelected(undefined)}
        />
      )}
    </TitledCard>
  )
}
