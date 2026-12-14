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
import { ArrowRight } from 'lucide-react'
import { useFormContext, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'

import {
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from '@/components/ui/input-group'

import {
  firstTokenFormSchema,
  type MetricFormValues,
} from '../lib/monitor-form'
import { formatFirstTokenTime } from '../lib/status-format'
import type { ChannelStatusItem } from '../types'

export function FirstTokenFields(props: { monitor?: ChannelStatusItem }) {
  const { t } = useTranslation()
  const { control } = useFormContext<MetricFormValues>()
  const raw = props.monitor?.average_first_token_ms
  const [compensation, floor] = useWatch({
    control,
    name: ['first_token_compensation', 'first_token_floor'],
  })
  const valid = firstTokenFormSchema.safeParse({
    first_token_compensation: compensation,
    first_token_floor: floor,
  }).success
  const reduced =
    raw == null ? null : raw - Math.round(Number(compensation) * 1000)
  const preview =
    raw == null || reduced == null
      ? null
      : Math.min(raw, Math.max(Math.round(Number(floor) * 1000), reduced))

  return (
    <section className='space-y-2 border-t border-dashed pt-3'>
      <div className='text-[15px] font-bold'>{t('Average first token')}</div>
      <div className='grid grid-cols-2 items-start gap-3'>
        {(
          [
            {
              name: 'first_token_compensation',
              label: t('First-token compensation'),
            },
            { name: 'first_token_floor', label: t('Minimum first-token time') },
          ] as const
        ).map(({ name, label }) => (
          <FormField
            key={name}
            control={control}
            name={name}
            render={({ field }) => (
              <FormItem className='min-w-0'>
                <FormLabel className='text-[13px] leading-snug font-semibold'>
                  {label}
                </FormLabel>
                <InputGroup className='h-9.5 rounded-xl'>
                  <FormControl>
                    <InputGroupInput
                      {...field}
                      inputMode='decimal'
                      className='pl-3 font-semibold tabular-nums md:text-[15px]'
                    />
                  </FormControl>
                  <InputGroupAddon align='inline-end'>
                    <InputGroupText className='text-xs'>
                      {t('seconds')}
                    </InputGroupText>
                  </InputGroupAddon>
                </InputGroup>
                <FormMessage className='text-xs' />
              </FormItem>
            )}
          />
        ))}
      </div>
      <p className='text-muted-foreground text-xs leading-relaxed'>
        {t(
          'Subtract from the average of successful streams. Times already below the minimum stay unchanged.'
        )}
      </p>
      {props.monitor && valid && (
        <div
          aria-live='polite'
          className='bg-muted/60 text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl px-3 py-2.5 text-xs tabular-nums'
        >
          {raw == null ? (
            t('No first-token samples in the last hour.')
          ) : (
            <>
              <span>
                {t('Measured first token')}{' '}
                <strong className='text-foreground text-sm'>
                  {formatFirstTokenTime(raw)}
                </strong>
              </span>
              <ArrowRight aria-hidden className='size-3.5' />
              <span>
                {t('Displayed time')}{' '}
                <strong className='text-primary text-sm'>
                  {formatFirstTokenTime(preview)}
                </strong>
              </span>
            </>
          )}
        </div>
      )}
    </section>
  )
}
