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
import { Download, FileText, ShieldAlert } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { CopyButton } from '@/components/copy-button'
import { Dialog } from '@/components/dialog'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { api } from '@/lib/api'
import { formatBytes } from '@/lib/format'
import { requireServerSuccess } from '@/lib/server-error-message'

import type { UsageLog } from '../../data/schema'
import { downloadLogFile } from '../../lib/export'
import { getReviewBlob } from '../../lib/review'
import { ReviewResponsePanel } from './review-response-panel'

type ReviewStatus = NonNullable<UsageLog['review_status']>
type Part = {
  index: number
  kind: 'text' | 'image' | 'file'
  text?: string
  name?: string
  mime?: string
  url?: string
  size?: number
}
interface ReviewData {
  record: {
    request_id: string
    status: ReviewStatus
    size: number
    media_type: string
  }
  parts: Part[]
  reason: string
  preview: string
  has_more: boolean
  fields?: Record<string, string[]> | null
}
type LogReviewProps = { id: string; status: ReviewStatus }

export function ReviewRequestButton(props: LogReviewProps) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const flagged = props.status === 'flagged'
  return (
    <>
      <Button
        type='button'
        className='usage-review-button h-6 min-h-0 shrink-0 gap-1 px-2 py-0 text-xs'
        size='sm'
        variant={flagged ? 'destructive' : 'outline'}
        aria-label={flagged ? t('View flagged request') : t('View request')}
        aria-haspopup='dialog'
        onClick={() => setOpen(true)}
      >
        {flagged && <ShieldAlert className='size-3.5' />}
        {flagged ? t('Flagged') : t('View')}
      </Button>
      {open && <ReviewDialog id={props.id} onClose={() => setOpen(false)} />}
    </>
  )
}

function ReviewDialog(props: { id: string; onClose: () => void }) {
  const { t } = useTranslation()
  const path = `/api/content-review/requests/${encodeURIComponent(props.id)}`
  const review = useQuery({
    queryKey: ['request-review', props.id],
    meta: { errorToast: false, redirectOnServerError: false },
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const response = await api.get<{ success: boolean; data: ReviewData }>(
        path,
        { signal, skipBusinessError: true }
      )
      return requireServerSuccess(response.data).data
    },
  })
  const data = review.data
  const labels: Record<ReviewStatus, string> = {
    stored: t('Saved'),
    queued: t('Pending review'),
    flagged: t('Flagged'),
    passed: t('No violation detected'),
    failed: t('Review failed'),
    skipped: t('Not reviewed'),
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) props.onClose()
      }}
      title={t('Request review')}
      description={
        <span className='font-mono text-xs break-all'>{props.id}</span>
      }
      contentClassName='review-dialog sm:max-w-3xl'
      bodyClassName='min-w-0'
    >
      {review.isPending && <LoadingState />}
      {review.isError && (
        <ErrorState
          title={t('This request is unavailable or has expired.')}
          onRetry={() => void review.refetch()}
        />
      )}
      {data && (
        <>
          <div className='mb-4 flex flex-wrap items-center gap-2 text-xs'>
            <Badge
              variant={
                data.record.status === 'flagged' ? 'destructive' : 'secondary'
              }
            >
              {labels[data.record.status]}
            </Badge>
            <span className='text-muted-foreground min-w-0 truncate'>
              {data.record.media_type.split(';')[0]}
            </span>
            <span className='text-muted-foreground'>
              {formatBytes(data.record.size)}
            </span>
            {data.record.status === 'queued' && (
              <Button
                size='sm'
                variant='ghost'
                disabled={review.isFetching}
                onClick={() => void review.refetch()}
              >
                {t('Refresh')}
              </Button>
            )}
            {data.reason && (
              <p className='bg-destructive/5 text-destructive w-full rounded-lg border p-3 text-sm leading-6 [overflow-wrap:anywhere] whitespace-pre-wrap'>
                {data.reason}
              </p>
            )}
          </div>
          <Tabs defaultValue='content' className='min-w-0'>
            <TabsList className='grid w-full grid-cols-3 group-data-horizontal/tabs:h-auto [&_[role=tab]]:min-w-0 [&_[role=tab]]:text-center [&_[role=tab]]:text-xs [&_[role=tab]]:whitespace-normal sm:[&_[role=tab]]:text-sm'>
              <TabsTrigger value='content'>{t('Request content')}</TabsTrigger>
              <TabsTrigger value='response'>{t('Model response')}</TabsTrigger>
              <TabsTrigger value='body'>{t('Request body')}</TabsTrigger>
            </TabsList>
            <TabsContent
              value='content'
              className='max-h-[55dvh] space-y-3 overflow-auto py-1'
            >
              {data.parts.length === 0 && (
                <p className='text-muted-foreground py-6 text-center text-sm'>
                  {t('No user input was extracted. Check the request body.')}
                </p>
              )}
              {data.parts.map((part) =>
                part.kind === 'text' ? (
                  <div
                    key={part.index}
                    className='bg-muted/40 rounded-xl border p-3 leading-6 [overflow-wrap:anywhere] whitespace-pre-wrap'
                  >
                    {part.text}
                  </div>
                ) : (
                  <ReviewFile
                    key={part.index}
                    part={part}
                    autoPreview={
                      part.index < 3 && data.record.size <= 2 * 1024 * 1024
                    }
                    path={`${path}/files/${part.index}`}
                  />
                )
              )}
            </TabsContent>
            <TabsContent value='response'>
              <ReviewResponsePanel id={props.id} path={path} />
            </TabsContent>
            <TabsContent value='body'>
              <ReviewBody data={data} path={`${path}/body`} />
            </TabsContent>
          </Tabs>
        </>
      )}
    </Dialog>
  )
}

function ReviewFile({
  part,
  path,
  autoPreview,
}: {
  part: Part
  path: string
  autoPreview: boolean
}) {
  const { t } = useTranslation()
  const [preview, setPreview] = useState('')
  const [showImage, setShowImage] = useState(autoPreview)
  const image = part.kind === 'image' && !part.url
  const file = useQuery({
    queryKey: ['request-review-attachment', path],
    gcTime: 0,
    enabled: image && showImage,
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: ({ signal }) => getReviewBlob(path, signal),
  })
  useEffect(() => {
    if (!file.data || !image) return
    const url = URL.createObjectURL(
      file.data.slice(0, file.data.size, part.mime)
    )
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [file.data, part.mime, image])
  const download = useMutation({
    gcTime: 0,
    mutationFn: async () =>
      downloadLogFile(
        part.name || 'file',
        file.data ?? (await getReviewBlob(path))
      ),
  })
  if (part.url) {
    return (
      <div className='bg-muted/40 rounded-lg border p-3 text-xs break-all'>
        <p className='text-muted-foreground mb-1'>{t('Image URL')}</p>
        <a
          className='text-primary underline'
          href={part.url}
          target='_blank'
          rel='noopener noreferrer'
        >
          {part.url}
        </a>
      </div>
    )
  }
  return (
    <div className='rounded-lg border p-2'>
      <div className='flex items-center gap-2 text-sm'>
        <FileText className='size-4 shrink-0' />
        <span className='min-w-0 truncate'>{part.name}</span>
        <span className='text-muted-foreground shrink-0 text-xs'>
          {formatBytes(part.size ?? 0)}
        </span>
        {image && !showImage && (
          <Button
            size='sm'
            variant='outline'
            className='ml-auto'
            onClick={() => setShowImage(true)}
          >
            {t('Preview')}
          </Button>
        )}
        <Button
          size='sm'
          variant='ghost'
          className='ml-auto'
          onClick={() => download.mutate()}
          disabled={download.isPending}
        >
          <Download className='size-4' />
          {t('Download')}
        </Button>
      </div>
      {image && file.isLoading && <LoadingState size='sm' />}
      {file.isError && (
        <ErrorState
          title={t('Preview unavailable')}
          onRetry={() => void file.refetch()}
        />
      )}
      {preview && (
        <img
          src={preview}
          alt={part.name || t('Image')}
          loading='lazy'
          className='mx-auto mt-2 max-h-72 max-w-full rounded-md object-contain'
        />
      )}
    </div>
  )
}

function ReviewBody({ data, path }: { data: ReviewData; path: string }) {
  const { t } = useTranslation()
  const [full, setFull] = useState<string>()
  const fields = data.fields
  const body = full ?? (fields ? JSON.stringify(fields, null, 2) : data.preview)
  const read = useMutation({
    gcTime: 0,
    mutationFn: async (action: 'view' | 'download') => {
      const blob = await getReviewBlob(path)
      if (action === 'download') {
        const suffix = data.record.media_type.includes('json')
          ? '.json'
          : '.bin'
        downloadLogFile(data.record.request_id + suffix, blob)
        return
      }
      setFull(await blob.text())
    },
  })
  return (
    <div className='space-y-2'>
      <div className='flex flex-wrap items-center justify-end gap-2'>
        {data.has_more && !fields && data.preview && full === undefined && (
          <Button
            variant='outline'
            size='sm'
            disabled={read.isPending}
            onClick={() => read.mutate('view')}
          >
            {t('Load full body')}
          </Button>
        )}
        {body && <CopyButton value={body} />}
        <Button
          variant='outline'
          size='sm'
          disabled={read.isPending}
          onClick={() => read.mutate('download')}
        >
          <Download className='size-4' />
          {t('Download request body')}
        </Button>
      </div>
      {fields && (
        <p className='text-muted-foreground text-xs'>
          {t(
            'Form fields are shown below. The download includes the original files.'
          )}
        </p>
      )}
      {body && (
        <pre className='bg-muted/40 max-h-[50dvh] min-w-0 overflow-auto rounded-lg border p-3 font-mono text-xs leading-5 [overflow-wrap:anywhere] whitespace-pre-wrap'>
          {body}
        </pre>
      )}
    </div>
  )
}
