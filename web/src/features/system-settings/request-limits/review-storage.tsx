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
import { HardDrive, RefreshCw, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import { toIntlLocale } from '@/i18n/languages'
import { formatBytes, formatNumber, formatPercent } from '@/lib/format'

import { SettingsControlGroup } from '../components/settings-form-layout'
import {
  clearReviewStorage,
  getReviewStorage,
  type ReviewStorage,
} from './content-review-api'

const storageKey = ['content-review-storage'] as const

function cleanupActive(data?: ReviewStorage) {
  return data?.task?.status === 'pending' || data?.task?.status === 'running'
}

export function ReviewStoragePanel() {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const client = useQueryClient()
  const [confirm, setConfirm] = useState(false)
  const watching = useRef('')
  const storage = useQuery({
    queryKey: storageKey,
    queryFn: getReviewStorage,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: true,
    refetchInterval: (query) =>
      cleanupActive(query.state.data) ? 2000 : false,
    meta: { errorToast: false, redirectOnServerError: false },
  })
  const clear = useMutation({
    mutationFn: clearReviewStorage,
    onSuccess: async (task) => {
      setConfirm(false)
      await client.cancelQueries({ queryKey: storageKey })
      watching.current = task.task_id
      client.setQueryData<ReviewStorage>(storageKey, {
        records: 0,
        stored_bytes: 0,
        task,
      })
      void storage.refetch()
    },
  })
  const task = storage.data?.task
  const active = cleanupActive(storage.data)
  useEffect(() => {
    if (!task) return
    if (active) {
      watching.current = task.task_id
      return
    }
    if (task.task_id !== watching.current) return
    watching.current = ''
    void client.invalidateQueries({ queryKey: ['logs'] })
    if (task.status === 'succeeded') {
      toast.success(t('Retained requests cleared'))
    }
  }, [active, client, t, task])

  const size = formatBytes(storage.data?.stored_bytes ?? 0, locale)
  const records = formatNumber(storage.data?.records ?? 0, locale)
  const progress = task?.state?.progress ?? 0
  const disabled =
    storage.isError ||
    storage.isFetching ||
    !storage.data?.records ||
    active ||
    clear.isPending
  return (
    <SettingsControlGroup className='review-panel review-storage'>
      <div className='flex flex-wrap items-center justify-between gap-3 py-1'>
        <div className='flex min-w-0 items-center gap-3'>
          <span className='bg-primary/10 text-primary flex size-10 shrink-0 items-center justify-center rounded-xl'>
            <HardDrive className='size-5' />
          </span>
          <div className='min-w-0 space-y-1'>
            <div className='flex flex-wrap items-baseline gap-x-2 gap-y-1'>
              <span className='text-sm font-medium'>{t('Review storage')}</span>
              {storage.isPending && <Skeleton className='h-5 w-24' />}
              {storage.isError && (
                <span className='text-destructive text-xs'>
                  {t('Unable to read storage usage.')}
                </span>
              )}
              {storage.isSuccess && active && (
                <span className='text-primary text-sm font-semibold tabular-nums'>
                  {t('Clearing requests')} · {formatPercent(progress)}
                </span>
              )}
              {storage.isSuccess && !active && (
                <>
                  <span className='font-mono text-lg font-semibold tabular-nums'>
                    {size}
                  </span>
                  <span className='text-muted-foreground text-xs'>
                    {t('{{records}} retained requests', { records })}
                  </span>
                  {Boolean(storage.data.saved_bytes) && (
                    <span className='text-primary text-xs font-medium'>
                      {t('Saved {{size}} by sharing history', {
                        size: formatBytes(
                          storage.data.saved_bytes ?? 0,
                          locale
                        ),
                      })}
                    </span>
                  )}
                </>
              )}
            </div>
            <p className='text-muted-foreground text-xs leading-5'>
              {t(
                'Compressed and encrypted requests, attachments and responses. Shared history is counted once.'
              )}
            </p>
          </div>
        </div>
        <div className='flex flex-wrap items-center gap-2'>
          <Button
            type='button'
            size='sm'
            variant='outline'
            onClick={() => void storage.refetch()}
            disabled={storage.isFetching || clear.isPending}
          >
            <RefreshCw
              className={storage.isFetching ? 'animate-spin' : undefined}
            />
            {t('Refresh')}
          </Button>
          <Button
            type='button'
            size='sm'
            variant='destructive'
            disabled={disabled}
            onClick={() => setConfirm(true)}
          >
            <Trash2 />
            {t('Clear retained requests')}
          </Button>
        </div>
      </div>
      {active && (
        <Progress aria-label={t('Clearing requests')} value={progress} />
      )}
      {task?.status === 'failed' && (
        <p role='alert' className='text-destructive text-xs'>
          {t(
            'Could not clear all retained requests. Check storage access and retry.'
          )}
        </p>
      )}
      <ConfirmDialog
        className='review-dialog'
        open={confirm}
        onOpenChange={(open) => {
          if (!clear.isPending) setConfirm(open)
        }}
        title={t('Clear all retained requests?')}
        desc={t(
          'Permanently delete retained requests, attachments, responses and review results for all users. Usage logs, settings and new requests will be kept.'
        )}
        confirmText={t('Clear retained requests')}
        destructive
        disabled={disabled}
        isLoading={clear.isPending}
        handleConfirm={() => clear.mutate()}
      >
        <div className='bg-muted/50 rounded-lg border px-3 py-2 text-sm font-medium tabular-nums'>
          {t('{{records}} retained requests', { records })} · {size}
        </div>
      </ConfirmDialog>
    </SettingsControlGroup>
  )
}
