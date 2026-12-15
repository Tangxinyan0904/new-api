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
import { useFormContext } from 'react-hook-form'
import { useTranslation } from 'react-i18next'

import {
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import {
  activityDateTime,
  type ActivityWindow,
} from '@/features/activities/schedule'
import { getCurrencyLabel } from '@/lib/currency'

import { SettingsFormGrid } from './settings-form-layout'

export function ActivityTimeFields(props: { disabled?: boolean }) {
  const { t } = useTranslation()
  const { control } = useFormContext<ActivityWindow>()
  return (
    <SettingsFormGrid className='items-start'>
      {(['starts_at', 'ends_at'] as const).map((name) => (
        <FormField
          key={name}
          name={name}
          control={control}
          render={({ field }) => (
            <FormItem>
              <FormLabel>
                {name === 'starts_at'
                  ? t('Activity starts (UTC+8)')
                  : t('Activity ends (UTC+8)')}
              </FormLabel>
              <FormControl>
                <Input
                  {...field}
                  type='datetime-local'
                  step={1}
                  disabled={props.disabled}
                  min='1970-01-01T08:00:01'
                  max='9999-12-31T23:59:59'
                  value={activityDateTime(field.value)}
                  onChange={(event) => {
                    const value = event.currentTarget.value
                    field.onChange(
                      value ? Date.parse(`${value}+08:00`) / 1000 : 0
                    )
                  }}
                />
              </FormControl>
              <FormDescription>
                {name === 'starts_at'
                  ? t('Leave blank to start when enabled.')
                  : t('The end time is excluded. Leave blank for no end date.')}
              </FormDescription>
              <FormMessage />
            </FormItem>
          )}
        />
      ))}
    </SettingsFormGrid>
  )
}

export function ActivityCapField(props: { label: string; disabled?: boolean }) {
  const { t } = useTranslation()
  const { control } = useFormContext<{ cap_amount: string }>()
  return (
    <FormField
      name='cap_amount'
      control={control}
      render={({ field }) => (
        <FormItem>
          <FormLabel>
            {props.label} ({getCurrencyLabel()})
          </FormLabel>
          <FormControl>
            <Input
              {...field}
              type='number'
              inputMode='decimal'
              min={0}
              step='any'
              disabled={props.disabled}
            />
          </FormControl>
          <FormDescription>{t('Set to 0 for no limit.')}</FormDescription>
          <FormMessage />
        </FormItem>
      )}
    />
  )
}
