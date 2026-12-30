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
import { Download, FileArchive, MessageSquareText } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { CopyButton } from '@/components/copy-button'
import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { toIntlLocale } from '@/i18n/languages'
import { api } from '@/lib/api'
import { formatBytes } from '@/lib/format'
import { requireServerSuccess } from '@/lib/server-error-message'

import { downloadLogFile } from '../../lib/export'
import { getReviewBlob } from '../../lib/review'

interface ResponseView {
  status: number
  media_type: string
  size: number
  partial: boolean
  text: string
  reasoning: string
  summary: string
  encrypted: boolean
  preview: string
  has_more: boolean
}

function responseExtension(mediaType: string) {
  if (mediaType === 'text/event-stream') return 'sse'
  if (mediaType === 'text/plain') return 'txt'
  if (mediaType === 'application/json' || mediaType.endsWith('+json')) {
    return 'json'
  }
  return 'bin'
}

// Loaded only while the root administrator is viewing this tab. Neither
// the preview nor a downloaded file should outlive the dialog in the cache.
export function ReviewResponsePanel(props: { id: string; path: string }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const query = useQuery({
    queryKey: ['request-review-response', props.id],
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    meta: { errorToast: false, redirectOnServerError: false },
    queryFn: async ({ signal }) => {
      const result = await api.get<{
        success: boolean
        data: ResponseView | null
      }>(`${props.path}/response`, { signal, skipBusinessError: true })
      return requireServerSuccess(result.data).data
    },
  })
  const download = useMutation({
    gcTime: 0,
    mutationFn: async (kind: 'response' | 'archive') => {
      const mediaType = query.data?.media_type
      if (!mediaType) return
      const bundle = kind === 'archive'
      const blob = await getReviewBlob(
        `${props.path}/${bundle ? 'archive' : 'response/body'}`
      )
      const suffix = bundle
        ? '.zip'
        : `-response.${responseExtension(mediaType)}`
      downloadLogFile(props.id + suffix, blob)
    },
  })
  if (query.isPending) return <LoadingState size='sm' />
  if (query.isError) {
    return (
      <ErrorState
        title={t('This response is unavailable or has expired.')}
        onRetry={() => void query.refetch()}
      />
    )
  }
  const data = query.data
  if (!data) {
    return (
      <EmptyState
        icon={MessageSquareText}
        className='min-h-36'
        title={t('No response was retained for this request.')}
      />
    )
  }

  const sections = [
    { label: t('Response text'), text: data.text },
    { label: t('Reasoning summary'), text: data.summary },
    { label: t('Reasoning returned by the model'), text: data.reasoning },
  ].filter((section) => section.text)
  return (
    <div className='min-w-0 space-y-3'>
      <div className='flex flex-wrap items-center gap-2 text-xs'>
        <Badge variant={data.status >= 400 ? 'destructive' : 'secondary'}>
          HTTP {data.status}
        </Badge>
        <span className='text-muted-foreground min-w-0 break-all'>
          {data.media_type}
        </span>
        <span className='text-muted-foreground'>
          {formatBytes(data.size, locale)}
        </span>
        <div className='ms-auto flex flex-wrap justify-end gap-2'>
          {data.size > 0 && (
            <Button
              size='sm'
              type='button'
              variant='outline'
              onClick={() => download.mutate('response')}
              disabled={download.isPending}
            >
              <Download className='size-4' />
              {t('Download response')}
            </Button>
          )}
          <Button
            size='sm'
            type='button'
            variant='outline'
            onClick={() => download.mutate('archive')}
            disabled={download.isPending}
          >
            <FileArchive className='size-4' />
            {t('Download request and response')}
          </Button>
        </div>
      </div>
      <div className='max-h-[50dvh] min-w-0 space-y-3 overflow-auto py-1'>
        {data.partial && (
          <p role='alert' className='text-destructive text-xs leading-5'>
            {t(
              'The stored response is incomplete. Only captured data is available.'
            )}
          </p>
        )}
        {data.has_more && (
          <p className='text-muted-foreground text-xs'>
            {t(
              'The preview is shortened. Download the response to see all retained data.'
            )}
          </p>
        )}
        {sections.map(({ label, text }) => (
          <section
            key={label}
            aria-label={label}
            className='bg-muted/30 rounded-xl border px-3 pb-3'
          >
            <div className='flex items-center justify-between gap-2'>
              <h4 className='text-sm font-semibold'>{label}</h4>
              <CopyButton
                value={text}
                aria-label={t('Copy {{section}}', { section: label })}
              />
            </div>
            <div className='text-sm leading-6 [overflow-wrap:anywhere] whitespace-pre-wrap select-text'>
              {text}
            </div>
          </section>
        ))}
        {data.encrypted && !data.reasoning && !data.summary && (
          <p className='text-muted-foreground text-xs leading-5'>
            {t(
              'The API returned only encrypted reasoning. No readable text or summary is available.'
            )}
          </p>
        )}
        {!sections.length && !data.encrypted && !data.partial && (
          <p className='text-muted-foreground text-sm'>
            {data.size
              ? t('This response has no displayable message text.')
              : t('The response body was empty.')}
          </p>
        )}
        {data.preview && (
          <Accordion defaultValue={sections.length ? [] : ['raw']}>
            <AccordionItem value='raw'>
              <AccordionTrigger>{t('Raw response')}</AccordionTrigger>
              <AccordionContent className='space-y-2'>
                <pre className='bg-muted/40 overflow-auto rounded-lg border p-3 font-mono text-xs leading-5 [overflow-wrap:anywhere] whitespace-pre-wrap'>
                  {data.preview}
                </pre>
              </AccordionContent>
            </AccordionItem>
          </Accordion>
        )}
      </div>
    </div>
  )
}
