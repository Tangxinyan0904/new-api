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
import { zodResolver } from '@hookform/resolvers/zod'
import { useMemo } from 'react'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import * as z from 'zod'

import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'

import {
  SettingsForm,
  SettingsSwitchContent,
  SettingsSwitchItem,
} from '../components/settings-form-layout'
import { SettingsPageFormActions } from '../components/settings-page-context'
import { SettingsSection } from '../components/settings-section'
import { useUpdateOption } from '../hooks/use-update-option'
import { safeJsonParse } from '../utils/json-parser'

const defaults = { enabled: false, window_minutes: 10, max_orders: 5 }

export function OrderLimitSection(props: { raw: string }) {
  const { t } = useTranslation()
  const updateOption = useUpdateOption()
  const schema = useMemo(() => {
    const integer = z
      .number({ error: t('Enter a whole number') })
      .int(t('Enter a whole number'))
    const windowError = t('Count must be between {{min}} and {{max}}', {
      min: 1,
      max: 1440,
    })
    const countError = t('Count must be between {{min}} and {{max}}', {
      min: 1,
      max: 1000,
    })
    return z.object({
      enabled: z.boolean(),
      window_minutes: integer.min(1, windowError).max(1440, windowError),
      max_orders: integer.min(1, countError).max(1000, countError),
    })
  }, [t])
  const saved = useMemo(() => {
    const parsed = schema.safeParse(
      safeJsonParse<unknown>(props.raw, { silent: true })
    )
    return parsed.success ? parsed.data : defaults
  }, [props.raw, schema])
  const form = useForm({
    resolver: zodResolver(schema),
    values: saved,
    mode: 'onChange',
  })
  const submit = form.handleSubmit((values) => {
    if (!form.formState.isDirty || updateOption.isPending) return
    updateOption.mutate(
      { key: 'order_limit', value: JSON.stringify(values) },
      {
        onSuccess: () => form.reset(values),
      }
    )
  })
  const fields = [
    { name: 'window_minutes', label: t('Rolling window (minutes)'), max: 1440 },
    { name: 'max_orders', label: t('Maximum orders per account'), max: 1000 },
  ] as const
  return (
    <SettingsSection title={t('Order Limits')}>
      <Form {...form}>
        <SettingsForm onSubmit={submit}>
          <SettingsPageFormActions
            onSave={submit}
            isSaving={updateOption.isPending}
            isSaveDisabled={!form.formState.isDirty}
          />
          <FormField
            control={form.control}
            name='enabled'
            render={({ field }) => (
              <SettingsSwitchItem>
                <SettingsSwitchContent>
                  <FormLabel>{t('Enable order limits')}</FormLabel>
                  <FormDescription>
                    {t(
                      'Wallet top-ups and subscription orders count toward the same limit.'
                    )}
                  </FormDescription>
                </SettingsSwitchContent>
                <FormControl>
                  <Switch
                    checked={field.value}
                    onCheckedChange={field.onChange}
                    disabled={updateOption.isPending}
                  />
                </FormControl>
              </SettingsSwitchItem>
            )}
          />
          {fields.map(({ name, label, max }) => (
            <FormField
              control={form.control}
              name={name}
              key={name}
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{label}</FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      type='number'
                      min={1}
                      max={max}
                      step={1}
                      value={Number.isFinite(field.value) ? field.value : ''}
                      onChange={(event) =>
                        field.onChange(event.currentTarget.valueAsNumber)
                      }
                      disabled={updateOption.isPending}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          ))}
          <p className='text-muted-foreground text-sm'>
            {t(
              'The first order over the limit is rejected and disables the account until an administrator re-enables it. This also applies to administrators.'
            )}{' '}
            {t(
              'Excess orders from super administrators are rejected without disabling their accounts.'
            )}
          </p>
        </SettingsForm>
      </Form>
    </SettingsSection>
  )
}
