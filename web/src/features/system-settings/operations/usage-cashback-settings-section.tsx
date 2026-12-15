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
import { useQueryClient } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'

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
import {
  validActivityCap,
  hasAtMostTwoDecimals,
} from '@/features/activities/rewards'
import { activityWindowValid } from '@/features/activities/schedule'
import { parseQuotaFromDollars, quotaUnitsToDollars } from '@/lib/format'

import {
  ActivityCapField,
  ActivityTimeFields,
} from '../components/activity-fields'
import {
  SettingsForm,
  SettingsFormGrid,
  SettingsSwitchField,
} from '../components/settings-form-layout'
import { SettingsPageFormActions } from '../components/settings-page-context'
import { SettingsSection } from '../components/settings-section'
import { useUpdateOption } from '../hooks/use-update-option'

const savedCashback = z.object({
  enabled: z.boolean(),
  starts_at: z.number().int().nonnegative(),
  ends_at: z.number().int().nonnegative(),
  rate_percent: z.number(),
  daily_cap_quota: z.number().int().nonnegative(),
})

export function UsageCashbackSettingsSection({ value }: { value: string }) {
  const { t } = useTranslation()
  let settings: z.infer<typeof savedCashback> | undefined
  try {
    settings = savedCashback.parse(JSON.parse(value))
  } catch {
    return <p role='alert'>{t('Invalid cashback settings.')}</p>
  }
  return (
    <SettingsSection title={t('Usage cashback')}>
      <CashbackForm key={value} settings={settings} />
    </SettingsSection>
  )
}

function CashbackForm({
  settings,
}: {
  settings: z.infer<typeof savedCashback>
}) {
  const { t } = useTranslation()
  const update = useUpdateOption()
  const client = useQueryClient()
  const schema = z
    .object({
      enabled: z.boolean(),
      starts_at: z.number().int().nonnegative(),
      ends_at: z.number().int().nonnegative(),
      rate_percent: z.string(),
      cap_amount: z
        .string()
        .refine(validActivityCap, t('Enter a valid non-negative amount.')),
    })
    .refine(activityWindowValid, {
      message: t('The activity end time must be later than its start time.'),
      path: ['ends_at'],
    })
    .refine(
      ({ enabled, rate_percent }) => {
        const rate = Number(rate_percent)
        return (
          rate_percent.trim() !== '' &&
          rate >= 0 &&
          rate <= 100 &&
          (!enabled || rate > 0) &&
          hasAtMostTwoDecimals(rate)
        )
      },
      {
        message: t(
          'Set a cashback rate above 0% and up to 100% with at most two decimal places.'
        ),
        path: ['rate_percent'],
      }
    )
  const form = useForm({
    defaultValues: {
      enabled: settings.enabled,
      starts_at: settings.starts_at,
      ends_at: settings.ends_at,
      rate_percent: String(settings.rate_percent),
      cap_amount: String(quotaUnitsToDollars(settings.daily_cap_quota)),
    },
    resolver: zodResolver(schema),
  })
  const save = form.handleSubmit(({ cap_amount, rate_percent, ...values }) => {
    update.mutate(
      {
        key: 'activity_usage_cashback',
        value: JSON.stringify({
          ...values,
          rate_percent: Number(rate_percent),
          daily_cap_quota: parseQuotaFromDollars(Number(cap_amount)),
        }),
      },
      {
        onSuccess: () => {
          void client.invalidateQueries({ queryKey: ['activity-center'] })
          void client.invalidateQueries({ queryKey: ['activity-cashback'] })
        },
      }
    )
  })
  return (
    <Form {...form}>
      <SettingsForm onSubmit={save} noValidate>
        <SettingsPageFormActions
          onSave={save}
          isSaving={update.isPending}
          isSaveDisabled={!form.formState.isDirty}
        />
        <FormField
          control={form.control}
          name='enabled'
          render={({ field }) => (
            <FormItem>
              <SettingsSwitchField
                controlId='enable-usage-cashback'
                label={t('Enable usage cashback')}
                checked={field.value}
                onCheckedChange={field.onChange}
                disabled={update.isPending}
              />
              <FormDescription>
                {t(
                  'Only settled wallet usage during the activity counts. Cashback can be claimed the next day, even after the activity ends.'
                )}
              </FormDescription>
            </FormItem>
          )}
        />
        <ActivityTimeFields disabled={update.isPending} />
        <SettingsFormGrid className='items-start'>
          <FormField
            control={form.control}
            name='rate_percent'
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t('Cashback rate (%)')}</FormLabel>
                <FormControl>
                  <Input
                    {...field}
                    type='number'
                    inputMode='decimal'
                    min={0}
                    max={100}
                    step='0.01'
                    disabled={update.isPending}
                  />
                </FormControl>
                <FormDescription>
                  {t(
                    'Each user’s first eligible API charge of the day sets their rate and daily cap.'
                  )}
                </FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />
          <ActivityCapField
            label={t('Daily cap per user')}
            disabled={update.isPending}
          />
        </SettingsFormGrid>
      </SettingsForm>
    </Form>
  )
}
