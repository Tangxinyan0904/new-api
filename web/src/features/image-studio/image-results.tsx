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
import { Image as ImageIcon } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/empty-state'
import { LoadingState } from '@/components/loading-state'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { getServerErrorMessage } from '@/lib/server-error-message'
import { cn } from '@/lib/utils'

import { StudioRouteCompatibilityError, type StudioImage } from './api'
import {
  GalleryPicture,
  ImageActions,
  type GalleryImage,
} from './gallery-image'
import {
  STUDIO_IMAGE_HISTORY_LIMIT,
  type StoredStudioImage,
} from './image-history'

export function ImageResults(props: {
  pending: boolean
  error: Error | null
  images?: StudioImage[]
  history?: StoredStudioImage[]
  failedIDs?: string[]
  historyError?: boolean
  onRetryHistory?: () => void
  onRemove?: (id: string) => Promise<void>
  onUseCurrentSite?: () => void
}) {
  const { t } = useTranslation()
  const [selectedID, setSelectedID] = useState('')
  const [removed, setRemoved] = useState<string[]>([])
  const entries = new Map<string, GalleryImage>()
  for (const image of props.images ?? []) {
    if (removed.includes(image.id)) continue
    entries.set(image.id, { id: image.id, original: image })
  }
  for (const image of props.history ?? []) {
    if (removed.includes(image.id)) continue
    entries.set(image.id, {
      ...entries.get(image.id),
      id: image.id,
      saved: image,
    })
  }
  const images = [...entries.values()]
  const selected = entries.get(selectedID) ?? images[0]
  async function removeImage(id: string) {
    if (!props.onRemove) return
    await props.onRemove(id)
    setRemoved((previous) => [...previous, id])
  }
  return (
    <div className='space-y-4'>
      {props.pending && <LoadingState message={t('Generating images…')} />}
      {props.error && (
        <Alert variant='destructive'>
          <AlertDescription className='break-words'>
            {getServerErrorMessage(props.error)}
          </AlertDescription>
          {props.error instanceof StudioRouteCompatibilityError &&
            props.onUseCurrentSite && (
              <Button
                type='button'
                variant='outline'
                size='sm'
                className='mt-2 w-fit'
                onClick={props.onUseCurrentSite}
              >
                {t('Switch to current site')}
              </Button>
            )}
        </Alert>
      )}
      {props.historyError && (
        <div
          role='status'
          className='text-muted-foreground flex flex-wrap items-center gap-2 text-xs'
        >
          {t('Could not load images saved in this browser.')}
          {props.onRetryHistory && (
            <Button
              type='button'
              variant='link'
              size='sm'
              onClick={props.onRetryHistory}
            >
              {t('Retry')}
            </Button>
          )}
        </div>
      )}
      {props.images?.length === 0 && !props.pending && !props.error && (
        <p role='status' className='text-muted-foreground text-sm'>
          {t('The model returned no images.')}
        </p>
      )}
      {!selected &&
        props.images?.length !== 0 &&
        !props.pending &&
        !props.error && (
          <EmptyState
            icon={ImageIcon}
            title={t('Your images will appear here')}
          />
        )}
      {selected && (
        <>
          <figure className='space-y-2'>
            <GalleryPicture item={selected} key={selected.id} />
            <ImageActions
              key={selected.id}
              item={selected}
              saveFailed={props.failedIDs?.includes(selected.id) === true}
              onRemove={props.onRemove && removeImage}
            />
          </figure>
          <div className='border-t pt-3'>
            <h3 className='text-sm font-medium'>{t('Recent images')}</h3>
            <p className='text-muted-foreground mt-1 text-xs'>
              {t(
                'This browser keeps up to {{count}} recent images for this account.',
                { count: STUDIO_IMAGE_HISTORY_LIMIT }
              )}
            </p>
            {images.length > 1 && (
              <div
                role='group'
                aria-label={t('Recent images')}
                className='mt-2 grid grid-cols-4 gap-2 sm:grid-cols-6'
              >
                {images.map((image, i) => (
                  <Button
                    type='button'
                    variant='ghost'
                    key={image.id}
                    aria-pressed={selected.id === image.id}
                    aria-label={t('Preview image {{number}}', {
                      number: i + 1,
                    })}
                    className={cn(
                      'bg-muted aspect-square h-auto w-full overflow-hidden rounded-lg p-0',
                      selected.id === image.id &&
                        'ring-primary ring-2 ring-offset-1'
                    )}
                    onClick={() => setSelectedID(image.id)}
                  >
                    <GalleryPicture item={image} thumbnail />
                  </Button>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}
