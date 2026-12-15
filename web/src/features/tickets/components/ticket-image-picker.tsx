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
import { useTranslation } from 'react-i18next'

import { ImageFilePicker } from '@/components/image-file-picker'

import { TICKET_LIMITS } from '../constants'
import { useTicketImageAdder } from '../hooks/use-ticket-image-adder'

export interface TicketImagePickerProps {
  value: File[]
  onChange: (files: File[]) => void
  disabled?: boolean
}

export function TicketImagePicker(props: TicketImagePickerProps) {
  const { t } = useTranslation()
  const addImages = useTicketImageAdder(props.value, props.onChange)
  return (
    <ImageFilePicker
      {...props}
      onAdd={addImages}
      testId='ticket-image-input'
      maxFiles={TICKET_LIMITS.MAX_IMAGES}
      hint={t(
        'PNG, JPEG, or WebP. Up to {{count}} images, {{size}} MB each. You can also paste screenshots.',
        {
          count: TICKET_LIMITS.MAX_IMAGES,
          size: TICKET_LIMITS.MAX_IMAGE_BYTES / 1024 / 1024,
        }
      )}
    />
  )
}
