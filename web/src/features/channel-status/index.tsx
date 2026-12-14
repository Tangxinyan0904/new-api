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
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Activity,
  CircleAlert,
  Loader2,
  ListOrdered,
  Info,
  Plus,
  RefreshCw,
  Timer,
} from 'lucide-react'
import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ConfirmDialog } from '@/components/confirm-dialog'
import type { GroupCategoryFilterValue } from '@/components/group-category-filter'
import { SectionPageLayout } from '@/components/layout'
import { Button } from '@/components/ui/button'
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { hasPermission } from '@/lib/admin-permissions'
import { apiKeyGroupCategory } from '@/lib/group-pricing'
import { handleServerError } from '@/lib/handle-server-error'
import { useAuthStore } from '@/stores/auth-store'

import {
  channelStatusQueryKeys,
  deleteChannelStatusMonitor,
  getChannelStatus,
} from './api'
import { MetricSettingsDialog } from './components/metric-settings-dialog'
import { MonitorFormDialog } from './components/monitor-form-dialog'
import { MonitorOrderDialog } from './components/monitor-order-dialog'
import { MonitorStatusCard } from './components/monitor-status-card'
import { MonitorStatusDetails } from './components/monitor-status-details'
import { StatusSummary } from './components/status-summary'
import { useChannelStatusRefresh } from './hooks/use-channel-status-refresh'
import type { ChannelStatusItem } from './types'

const monitorGrid =
  'grid min-w-0 grid-cols-1 gap-3.5 pe-1 pb-1.5 @min-[43rem]/status:grid-cols-2 @min-[65rem]/status:grid-cols-3 @min-[88rem]/status:grid-cols-4'

function ChannelStatusLoading() {
  return (
    <div className='@container/status space-y-4'>
      <Skeleton className='h-8 w-full' />
      <div className={monitorGrid}>
        {Array.from({ length: 4 }, (_, index) => (
          <Skeleton key={index} className='h-[12.5rem] w-full' />
        ))}
      </div>
    </div>
  )
}

function RefreshControls(props: {
  isFetching: boolean
  onRefresh: () => Promise<void>
}) {
  const { t } = useTranslation()
  const refresh = useChannelStatusRefresh(props.onRefresh)
  const refreshing = refresh.isRefreshing || props.isFetching

  return (
    <div className='flex min-w-0 items-center gap-1.5'>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type='button'
              size='icon-sm'
              variant='outline'
              aria-label={t('Refresh channel status')}
              disabled={refreshing}
              onClick={() => void refresh.refreshNow()}
            />
          }
        >
          {refreshing ? (
            <Loader2 className='animate-spin' aria-hidden='true' />
          ) : (
            <RefreshCw aria-hidden='true' />
          )}
        </TooltipTrigger>
        <TooltipContent>{t('Refresh channel status')}</TooltipContent>
      </Tooltip>

      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type='button'
              size='icon-sm'
              variant={refresh.enabled ? 'secondary' : 'outline'}
              aria-label={
                refresh.enabled
                  ? t('Pause automatic refresh')
                  : t('Resume automatic refresh')
              }
              aria-pressed={refresh.enabled}
              onClick={refresh.toggle}
            />
          }
        >
          <Timer aria-hidden='true' />
        </TooltipTrigger>
        <TooltipContent>
          {refresh.enabled
            ? t('Pause automatic refresh')
            : t('Resume automatic refresh')}
        </TooltipContent>
      </Tooltip>

      <span className='text-muted-foreground text-xs tabular-nums max-[370px]:sr-only sm:min-w-[6.75rem]'>
        {refresh.enabled
          ? t('Refreshes in {{seconds}}s', {
              seconds: refresh.secondsRemaining,
            })
          : t('Auto refresh paused')}
      </span>
    </div>
  )
}

export function ChannelStatus() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const user = useAuthStore((state) => state.auth.user)
  const canManage = hasPermission(user, 'channel', 'write')
  const [selectedMonitorId, setSelectedMonitorId] = useState<number | null>(
    null
  )
  const [filter, setFilter] = useState<GroupCategoryFilterValue>('All')
  const [metricMonitorId, setMetricMonitorId] = useState<number | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [orderOpen, setOrderOpen] = useState(false)
  const [editingMonitor, setEditingMonitor] =
    useState<ChannelStatusItem | null>(null)
  const [deletingMonitor, setDeletingMonitor] =
    useState<ChannelStatusItem | null>(null)
  const statusQuery = useQuery({
    queryKey: channelStatusQueryKeys.status,
    queryFn: getChannelStatus,
  })
  const items = statusQuery.data?.items ?? []
  const categoryCounts = new Map<GroupCategoryFilterValue, number>([
    ['All', items.length],
  ])
  const visible: ChannelStatusItem[] = []
  for (const monitor of items) {
    // Older servers omit category and only share the group name with staff.
    const category =
      monitor.group_category ??
      apiKeyGroupCategory(monitor.group ?? monitor.public_name)
    categoryCounts.set(category, (categoryCounts.get(category) ?? 0) + 1)
    if (filter === 'All' || filter === category) visible.push(monitor)
  }
  const refreshAll = useCallback(async () => {
    await queryClient.refetchQueries({
      queryKey: channelStatusQueryKeys.all,
      type: 'active',
    })
  }, [queryClient])

  const handleMonitorSelect = useCallback((monitor: ChannelStatusItem) => {
    setSelectedMonitorId(monitor.id)
  }, [])

  const openMetricSettings = (monitor: ChannelStatusItem) => {
    setMetricMonitorId(monitor.id)
  }

  const openForm = (monitor: ChannelStatusItem | null) => {
    setEditingMonitor(monitor)
    setFormOpen(true)
  }

  const deleteMutation = useMutation({
    mutationFn: (monitor: ChannelStatusItem) =>
      deleteChannelStatusMonitor(monitor.id),
    onSuccess: async (result) => {
      if (!result.success) {
        handleServerError(result)
        return
      }
      toast.success(t('Monitor deleted'))
      setDeletingMonitor(null)
      await queryClient.invalidateQueries({
        queryKey: channelStatusQueryKeys.all,
      })
    },
  })

  return (
    <TooltipProvider>
      <SectionPageLayout
        className='channel-status-page'
        stackActionsOnMobile={canManage}
      >
        <SectionPageLayout.Title>
          <span className='flex min-w-0 items-center gap-2.5 text-xl font-bold text-[#25394f] sm:text-2xl dark:text-slate-100'>
            <span className='inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-linear-to-br from-[#ffabc1] to-[#ff7698] text-white shadow-[0_4px_9px_#ff799a40]'>
              <Activity className='size-5' aria-hidden />
            </span>
            <span className='truncate'>{t('Channel Status')}</span>
          </span>
        </SectionPageLayout.Title>
        <SectionPageLayout.Actions>
          <RefreshControls
            isFetching={statusQuery.isFetching}
            onRefresh={refreshAll}
          />
          {canManage &&
            (items.length > 1 || statusQuery.data?.custom_order) && (
              <Button
                type='button'
                variant='outline'
                size='sm'
                onClick={() => setOrderOpen(true)}
              >
                <ListOrdered data-icon='inline-start' aria-hidden />
                {t('Card order')}
              </Button>
            )}
          {canManage ? (
            <Button
              type='button'
              size='sm'
              title={t('Add monitor')}
              className='max-sm:size-8 max-sm:px-0'
              onClick={() => openForm(null)}
            >
              <Plus data-icon='inline-start' aria-hidden='true' />
              <span className='max-sm:sr-only'>{t('Add monitor')}</span>
            </Button>
          ) : null}
        </SectionPageLayout.Actions>
        <SectionPageLayout.Content>
          {statusQuery.isLoading ? <ChannelStatusLoading /> : null}
          {statusQuery.isError && !statusQuery.data ? (
            <Empty className='min-h-72 border'>
              <EmptyHeader>
                <EmptyMedia variant='icon'>
                  <CircleAlert aria-hidden='true' />
                </EmptyMedia>
                <EmptyTitle>{t('Channel status unavailable')}</EmptyTitle>
                <EmptyDescription>
                  {t('Try refreshing the page in a moment.')}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : null}
          {statusQuery.data ? (
            <div className='@container/status space-y-4'>
              <StatusSummary
                data={statusQuery.data}
                value={filter}
                counts={categoryCounts}
                onChange={setFilter}
              />
              {items.length > 0 && visible.length === 0 ? (
                <Empty className='min-h-64'>
                  <EmptyHeader>
                    <EmptyMedia variant='icon'>
                      <Activity aria-hidden />
                    </EmptyMedia>
                    <EmptyTitle>{t('No matching monitors')}</EmptyTitle>
                  </EmptyHeader>
                </Empty>
              ) : null}
              {statusQuery.data.items.length === 0 ? (
                <Empty className='min-h-72 border'>
                  <EmptyHeader>
                    <EmptyMedia variant='icon'>
                      <Activity aria-hidden='true' />
                    </EmptyMedia>
                    <EmptyTitle>
                      {t('No published channel monitors')}
                    </EmptyTitle>
                    <EmptyDescription>
                      {canManage
                        ? t('Add a monitor to show how a group is doing.')
                        : t('No channel status data is currently published.')}
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : (
                <div className={monitorGrid}>
                  {visible.map((monitor) => (
                    <MonitorStatusCard
                      key={monitor.id}
                      monitor={monitor}
                      bucketSeconds={statusQuery.data.bucket_seconds}
                      onSelect={handleMonitorSelect}
                      onMetricSettings={
                        canManage ? openMetricSettings : undefined
                      }
                      onEdit={canManage ? openForm : undefined}
                      onDelete={canManage ? setDeletingMonitor : undefined}
                    />
                  ))}
                </div>
              )}
              {visible.some((m) => m.cache_enabled) ? (
                <p className='flex items-start gap-2 text-xs leading-relaxed text-slate-600 dark:text-slate-300'>
                  <Info
                    className='mt-0.5 size-4 shrink-0 text-sky-600 dark:text-sky-300'
                    aria-hidden
                  />
                  {t(
                    'Cache hit rate is cached input tokens divided by total input tokens.'
                  )}
                </p>
              ) : null}
            </div>
          ) : null}
        </SectionPageLayout.Content>
      </SectionPageLayout>

      {canManage && orderOpen && (
        <MonitorOrderDialog
          items={items}
          customOrder={statusQuery.data?.custom_order ?? false}
          onOpenChange={setOrderOpen}
        />
      )}
      <MonitorStatusDetails
        monitorId={selectedMonitorId}
        onMetricSettings={canManage ? openMetricSettings : undefined}
        open={selectedMonitorId !== null}
        onOpenChange={(open) => {
          if (!open) setSelectedMonitorId(null)
        }}
      />
      {canManage ? (
        <>
          <MetricSettingsDialog
            monitor={items.find((item) => item.id === metricMonitorId) ?? null}
            onOpenChange={(open) => {
              if (!open) setMetricMonitorId(null)
            }}
          />
          <MonitorFormDialog
            open={formOpen}
            monitor={editingMonitor}
            onOpenChange={setFormOpen}
          />
          <ConfirmDialog
            open={deletingMonitor !== null}
            onOpenChange={(open) => {
              if (!open) setDeletingMonitor(null)
            }}
            title={t('Delete monitor {{name}}?', {
              name: deletingMonitor?.public_name ?? '',
            })}
            desc={t(
              'The group is no longer shown on the status page. Its call logs are kept.'
            )}
            confirmText={t('Delete')}
            destructive
            isLoading={deleteMutation.isPending}
            handleConfirm={() => {
              if (deletingMonitor) deleteMutation.mutate(deletingMonitor)
            }}
          />
        </>
      ) : null}
    </TooltipProvider>
  )
}
