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
import { Download, ExternalLink, Loader2, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { Button } from '@/components/ui/button'

import type { StudioImage } from './api'
import { downloadStudioImage } from './image-file'
import type { StoredStudioImage } from './image-history'
import { getStudioImageOriginal } from './use-studio-gallery'

export type GalleryImage = {
  id: string
  original?: StudioImage
  saved?: StoredStudioImage
}

export function GalleryPicture(props: {
  item: GalleryImage
  thumbnail?: boolean
}) {
  const { t } = useTranslation()
  const { original, saved } = props.item
  const blob = saved?.blob
  const [url, setURL] = useState<string>()
  useEffect(() => {
    if (!blob) return
    const objectURL = URL.createObjectURL(blob)
    setURL(objectURL)
    return () => URL.revokeObjectURL(objectURL)
  }, [blob])

  const src = url ?? original?.src
  return (
    <img
      src={src}
      alt={props.thumbnail ? '' : t('Generated image')}
      loading={props.thumbnail ? 'lazy' : undefined}
      referrerPolicy='no-referrer'
      className={
        props.thumbnail
          ? 'size-full object-cover'
          : 'bg-muted max-h-[65vh] w-full rounded-xl object-contain'
      }
    />
  )
}

export function ImageActions(props: {
  item: GalleryImage
  saveFailed: boolean
  onRemove?: (id: string) => Promise<void>
}) {
  const { t } = useTranslation()
  const [downloading, setDownloading] = useState(false)
  const [downloadFailed, setDownloadFailed] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [deleteFailed, setDeleteFailed] = useState(false)
  const { id, original, saved } = props.item
  async function download() {
    setDownloading(true)
    setDownloadFailed(false)
    try {
      const blob =
        saved?.blob ?? (original && (await getStudioImageOriginal(original)))
      if (!blob) throw new Error('Image unavailable')
      await downloadStudioImage(blob, id)
    } catch {
      setDownloadFailed(true)
    } finally {
      setDownloading(false)
    }
  }
  async function remove() {
    if (!props.onRemove) return
    setDeleting(true)
    setDeleteFailed(false)
    try {
      await props.onRemove(id)
      setConfirming(false)
    } catch {
      setDeleteFailed(true)
    } finally {
      setDeleting(false)
    }
  }
  return (
    <>
      <div className='flex flex-wrap items-center gap-2'>
        <Button
          size='sm'
          type='button'
          disabled={downloading}
          onClick={() => void download()}
        >
          {downloading ? <Loader2 className='animate-spin' /> : <Download />}
          {t('Download')}
        </Button>
        {(downloadFailed || props.saveFailed) &&
          original &&
          /^https?:\/\//i.test(original.src) && (
            <Button
              size='sm'
              variant='outline'
              render={
                <a
                  href={original.src}
                  target='_blank'
                  rel='noopener noreferrer'
                />
              }
            >
              <ExternalLink />
              {t('Open image')}
            </Button>
          )}
        {saved && props.onRemove && (
          <Button
            size='icon-sm'
            type='button'
            variant='ghost'
            className='text-muted-foreground ms-auto'
            aria-label={t('Delete')}
            onClick={() => setConfirming(true)}
          >
            <Trash2 />
          </Button>
        )}
      </div>
      {(downloadFailed || props.saveFailed) && (
        <p role='status' className='text-muted-foreground text-xs'>
          {downloadFailed
            ? t('Could not download this image.')
            : t('This image could not be saved in this browser.')}
        </p>
      )}
      {confirming && (
        <ConfirmDialog
          open
          onOpenChange={setConfirming}
          destructive
          isLoading={deleting}
          title={t('Delete')}
          desc={
            deleteFailed
              ? t('Delete failed')
              : t('Remove this image from this browser?')
          }
          confirmText={t('Delete')}
          handleConfirm={() => void remove()}
        />
      )}
    </>
  )
}
