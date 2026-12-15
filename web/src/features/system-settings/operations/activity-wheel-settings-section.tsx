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
import { useMemo } from 'react'
import { useFieldArray, useForm, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'

import { Button } from '@/components/ui/button'
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { activityWindowValid } from '@/features/activities/schedule'
import { toIntlLocale } from '@/i18n/languages'

import { ActivityTimeFields } from '../components/activity-fields'
import {
  SettingsForm,
  SettingsSwitchField,
} from '../components/settings-form-layout'
import { SettingsPageFormActions } from '../components/settings-page-context'
import { SettingsSection } from '../components/settings-section'
import { useUpdateOption } from '../hooks/use-update-option'

const poolError =
  'Configure up to 32 prizes and add at least one before enabling the wheel.'
const rangeError =
  'Prize amounts must be between 0 and 1,000,000 USD and weights must be whole numbers from 1 to 1,000,000.'
const precisionError =
  'The prize amount must convert to whole quota units and have at most six decimal places.'

const storedWheel = z.object({
  enabled: z.boolean(),
  starts_at: z.number().int().nonnegative().default(0),
  ends_at: z.number().int().nonnegative().default(0),
  prizes: z.array(z.object({ amount_usd: z.number(), weight: z.number() })),
})

function readWheel(value: string) {
  try {
    const parsed = storedWheel.parse(JSON.parse(value))
    return {
      enabled: parsed.enabled,
      starts_at: parsed.starts_at,
      ends_at: parsed.ends_at,
      prizes: parsed.prizes.map((prize) => ({
        amount_usd: String(prize.amount_usd),
        weight: String(prize.weight),
      })),
    }
  } catch {
    return null
  }
}

export function ActivityWheelSettingsSection(props: { value: string }) {
  const { t } = useTranslation()
  const defaults = useMemo(() => readWheel(props.value), [props.value])
  return (
    <SettingsSection title={t('Prize wheel')}>
      {defaults ? (
        <WheelPrizeForm key={props.value} defaults={defaults} />
      ) : (
        <p role='alert'>{t('Unable to read the saved prize pool.')}</p>
      )}
    </SettingsSection>
  )
}

function WheelPrizeForm(props: {
  defaults: NonNullable<ReturnType<typeof readWheel>>
}) {
  const { t, i18n } = useTranslation()
  const updateOption = useUpdateOption()
  const client = useQueryClient()
  const schema = z
    .object({
      enabled: z.boolean(),
      starts_at: z.number().int().nonnegative(),
      ends_at: z.number().int().nonnegative(),
      prizes: z
        .array(
          z.object({
            amount_usd: z
              .string()
              .min(1, t(rangeError))
              .regex(/^(?:\d+(?:\.\d{0,6})?|\.\d{1,6})$/, t(precisionError))
              .refine((value) => Number(value) <= 1_000_000, t(rangeError)),
            weight: z
              .string()
              .regex(/^\d+$/, t(rangeError))
              .refine(
                (value) => Number(value) >= 1 && Number(value) <= 1_000_000,
                t(rangeError)
              ),
          })
        )
        .max(32, t(poolError)),
    })
    .refine(activityWindowValid, {
      message: t('The activity end time must be later than its start time.'),
      path: ['ends_at'],
    })
    .refine((value) => !value.enabled || value.prizes.length > 0, {
      message: t(poolError),
      path: ['enabled'],
    })
  const form = useForm({
    defaultValues: props.defaults,
    resolver: zodResolver(schema),
    mode: 'onChange',
  })
  const prizes = useFieldArray({ control: form.control, name: 'prizes' })
  const rows = useWatch({ control: form.control, name: 'prizes' })
  const weights = rows.map((row) => Number(row.weight))
  const total = weights.every(
    (w) => Number.isInteger(w) && w > 0 && w <= 1_000_000
  )
    ? weights.reduce((sum, w) => sum + w, 0)
    : 0
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const probability = useMemo(
    () =>
      new Intl.NumberFormat(locale, {
        style: 'percent',
        maximumSignificantDigits: 5,
      }),
    [locale]
  )

  const save = form.handleSubmit((values) => {
    updateOption.mutate(
      {
        key: 'activity_wheel',
        value: JSON.stringify({
          enabled: values.enabled,
          starts_at: values.starts_at || undefined,
          ends_at: values.ends_at || undefined,
          prizes: values.prizes.map((prize) => ({
            amount_usd: Number(prize.amount_usd),
            weight: Number(prize.weight),
          })),
        }),
      },
      {
        onSuccess: () => {
          void client.invalidateQueries({ queryKey: ['activity-wheel'] })
          void client.invalidateQueries({ queryKey: ['activity-center'] })
        },
      }
    )
  })
  return (
    <Form {...form}>
      <SettingsForm onSubmit={save} noValidate>
        <SettingsPageFormActions
          onSave={save}
          isSaving={updateOption.isPending}
          isSaveDisabled={!form.formState.isDirty}
        />
        <FormField
          control={form.control}
          name='enabled'
          render={({ field }) => (
            <FormItem>
              <SettingsSwitchField
                controlId='enable-prize-wheel'
                label={t('Enable prize wheel')}
                checked={field.value}
                onCheckedChange={field.onChange}
                disabled={updateOption.isPending}
              />
              <FormMessage />
            </FormItem>
          )}
        />
        <ActivityTimeFields disabled={updateOption.isPending} />
        <div className='space-y-3'>
          {prizes.fields.map((prize, index) => (
            <fieldset
              key={prize.id}
              disabled={updateOption.isPending}
              className='grid min-w-0 items-start gap-3 rounded-lg border p-3 sm:grid-cols-4'
            >
              <legend className='px-1 text-sm font-medium'>
                {t('Prize {{number}}', { number: index + 1 })}
              </legend>
              <FormField
                control={form.control}
                name={`prizes.${index}.amount_usd`}
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('Prize amount (USD)')}</FormLabel>
                    <FormControl>
                      <Input
                        type='number'
                        step='0.000001'
                        min={0}
                        max={1000000}
                        {...field}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name={`prizes.${index}.weight`}
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('Weight')}</FormLabel>
                    <FormControl>
                      <Input
                        type='number'
                        step={1}
                        min={1}
                        max={1000000}
                        {...field}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <div className='space-y-2 text-sm'>
                <span>{t('Probability')}</span>
                <output className='block tabular-nums'>
                  {total > 0 ? probability.format(weights[index] / total) : '—'}
                </output>
              </div>
              <Button
                type='button'
                variant='outline'
                size='sm'
                className='justify-self-start sm:self-center'
                onClick={() => prizes.remove(index)}
              >
                {t('Remove')}
              </Button>
            </fieldset>
          ))}
          <Button
            type='button'
            variant='outline'
            disabled={updateOption.isPending || prizes.fields.length >= 32}
            onClick={() => prizes.append({ amount_usd: '0', weight: '1' })}
          >
            {t('Add prize')}
          </Button>
        </div>
      </SettingsForm>
    </Form>
  )
}
