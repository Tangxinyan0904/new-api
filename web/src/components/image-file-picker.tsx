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
import { ImagePlus, X } from 'lucide-react'
import { useEffect, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { IMAGE_FILE_TYPES } from '@/lib/image-selection'

export interface ImageFilePickerProps {
  value: File[]
  onChange: (files: File[]) => void
  onAdd: (files: File[]) => void
  disabled?: boolean
  maxFiles: number
  hint: string
  testId?: string
}

export function ImageFilePicker(props: ImageFilePickerProps) {
  const { t } = useTranslation()
  const inputRef = useRef<HTMLInputElement>(null)
  const previews = useMemo(
    () => props.value.map((file) => URL.createObjectURL(file)),
    [props.value]
  )
  useEffect(
    () => () => previews.forEach((url) => URL.revokeObjectURL(url)),
    [previews]
  )
  const full = props.value.length >= props.maxFiles

  return (
    <div className='flex flex-col gap-2'>
      {props.value.length > 0 && (
        <ul className='flex flex-wrap gap-2' aria-label={t('Attached images')}>
          {props.value.map((file, index) => (
            <li
              key={previews[index]}
              className='group relative size-16 overflow-hidden rounded-md border'
            >
              <img
                src={previews[index]}
                alt={file.name}
                className='size-full object-cover'
              />
              <Button
                type='button'
                size='icon-xs'
                variant='secondary'
                className='absolute top-1 right-1 opacity-90'
                aria-label={t('Remove image {{name}}', { name: file.name })}
                disabled={props.disabled}
                onClick={() =>
                  props.onChange(props.value.filter((_, i) => i !== index))
                }
              >
                <X aria-hidden='true' />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className='flex flex-wrap items-center gap-2'>
        <Button
          type='button'
          size='sm'
          variant='outline'
          disabled={props.disabled || full}
          onClick={() => inputRef.current?.click()}
        >
          <ImagePlus data-icon='inline-start' aria-hidden='true' />
          {t('Add image')}
        </Button>
        <span className='text-muted-foreground text-xs'>{props.hint}</span>
      </div>
      <input
        ref={inputRef}
        type='file'
        accept={IMAGE_FILE_TYPES.join(',')}
        multiple
        hidden
        data-testid={props.testId}
        onChange={(event) => {
          props.onAdd([...(event.currentTarget.files ?? [])])
          event.currentTarget.value = ''
        }}
      />
    </div>
  )
}
