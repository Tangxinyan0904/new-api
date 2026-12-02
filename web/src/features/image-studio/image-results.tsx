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
import { Download, ExternalLink, Image as ImageIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/empty-state'
import { LoadingState } from '@/components/loading-state'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { getServerErrorMessage } from '@/lib/server-error-message'

import { StudioRouteCompatibilityError, type StudioImage } from './api'

export function ImageResults(props: {
  pending: boolean
  error: Error | null
  images?: StudioImage[]
  onUseCurrentSite?: () => void
}) {
  const { t } = useTranslation()
  if (props.pending) return <LoadingState message={t('Generating images…')} />
  if (props.error) {
    return (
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
    )
  }
  if (!props.images?.length) {
    return (
      <EmptyState
        icon={ImageIcon}
        title={
          props.images
            ? t('The model returned no images.')
            : t('Your images will appear here')
        }
      />
    )
  }
  return (
    <div className='grid gap-4'>
      {props.images.map((image, i) => (
        <figure key={image.id} className='space-y-2'>
          <img
            alt={t('Generated image')}
            src={image.src}
            referrerPolicy='no-referrer'
            className='bg-muted max-h-[70vh] w-full rounded-xl object-contain'
          />
          <Button
            variant='outline'
            size='sm'
            render={
              <a
                href={image.src}
                download={
                  image.extension
                    ? `image-${i + 1}.${image.extension}`
                    : undefined
                }
                target={image.extension ? undefined : '_blank'}
                rel='noopener noreferrer'
              />
            }
          >
            {image.extension ? <Download /> : <ExternalLink />}
            {image.extension ? t('Download') : t('Open image')}
          </Button>
        </figure>
      ))}
    </div>
  )
}
