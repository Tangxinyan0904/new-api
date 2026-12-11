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

import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'

import {
  imageParameters,
  supportsCompression,
  validCustomSize,
  validCompression,
} from './parameters'

export function ModelSettings({
  model,
  values,
  disabled,
  onChange,
}: {
  model: string
  values: Record<string, string>
  disabled: boolean
  onChange: (key: string, value: string) => void
}) {
  const { t } = useTranslation()
  const custom = values.size === 'custom'
  const optionLabels: Record<string, string> = {
    auto: t('Auto'),
    low: t('Low'),
    medium: t('Medium'),
    high: t('High'),
    xhigh: t('Extra high'),
    max: t('Maximum'),
    standard: t('Standard'),
    hd: 'HD',
    opaque: t('Opaque'),
    transparent: t('Transparent'),
    natural: t('Natural'),
    vivid: t('Vivid'),
    custom: t('Custom'),
    png: 'PNG',
    jpeg: 'JPEG',
    webp: 'WebP',
  }
  return (
    <div className='grid grid-cols-2 gap-3 [&_[data-slot=native-select-wrapper]]:w-full'>
      {imageParameters(model, values).map((field) => (
        <div key={field.key} className='min-w-0 space-y-1.5'>
          <Label htmlFor={`studio-${field.key}`}>{t(field.label)}</Label>
          <NativeSelect
            id={`studio-${field.key}`}
            disabled={disabled}
            value={values[field.key] ?? ''}
            onChange={(e) => onChange(field.key, e.target.value)}
          >
            <NativeSelectOption value=''>
              {t('Model default')}
            </NativeSelectOption>
            {field.choices.map((v) => (
              <NativeSelectOption key={v} value={v}>
                {optionLabels[v] ?? v}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      ))}
      {custom && (
        <div className='col-span-2 space-y-1.5'>
          <Label htmlFor='studio-custom'>{t('Custom dimensions')}</Label>
          <Input
            id='studio-custom'
            disabled={disabled}
            placeholder='1536x864'
            value={values.customSize ?? ''}
            onChange={(e) => onChange('customSize', e.target.value)}
            aria-invalid={!validCustomSize(values.customSize ?? '')}
          />
          {!validCustomSize(values.customSize ?? '') && (
            <p className='text-muted-foreground text-xs'>
              {t(
                'Use multiples of 16, up to 3840 px per side, a ratio up to 3:1 and 655360–8294400 total pixels.'
              )}
            </p>
          )}
        </div>
      )}
      {supportsCompression(values.output_format) && (
        <div className='space-y-1.5'>
          <Label htmlFor='studio-compression'>{t('Compression (%)')}</Label>
          <Input
            type='number'
            id='studio-compression'
            disabled={disabled}
            placeholder='100'
            min={0}
            max={100}
            step={1}
            value={values.compression ?? ''}
            onChange={(e) => onChange('compression', e.target.value)}
            aria-invalid={!validCompression(values.compression)}
          />
        </div>
      )}
    </div>
  )
}
