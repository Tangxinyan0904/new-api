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
import { invoiceCents } from '@/features/invoices/form'

import {
  SettingsForm,
  SettingsFormGrid,
} from '../components/settings-form-layout'
import { SettingsPageFormActions } from '../components/settings-page-context'
import { SettingsSection } from '../components/settings-section'
import { useSettingsForm } from '../hooks/use-settings-form'
import { useUpdateOption } from '../hooks/use-update-option'

type LimitValues = {
  ticket_setting: { daily_limit: number }
  token_setting: { max_user_tokens: number }
  invoice_setting: { minimum_recharge_cny: string }
}

export function OtherLimitsSection(props: { defaultValues: LimitValues }) {
  const { t } = useTranslation()
  const updateOption = useUpdateOption()
  const schema = z.object({
    ticket_setting: z.object({
      daily_limit: z
        .number(t('Amount must be a whole number'))
        .int(t('Amount must be a whole number'))
        .min(0, t('Value must be at least 0')),
    }),
    token_setting: z.object({
      max_user_tokens: z
        .number(t('Enter a positive integer'))
        .int(t('Enter a positive integer'))
        .min(1, t('Enter a positive integer')),
    }),
    invoice_setting: z.object({
      minimum_recharge_cny: z
        .string()
        .trim()
        .refine(
          (value) => !value.startsWith('-') && invoiceCents(value) >= 0,
          t('Enter a non-negative CNY amount with at most two decimal places')
        ),
    }),
  })
  const { form, handleSubmit, handleReset, isDirty, isSubmitting } =
    useSettingsForm<LimitValues>({
      resolver: zodResolver(schema),
      mode: 'onChange',
      defaultValues: props.defaultValues,
      onSubmit: async (_values, changedFields) => {
        for (const [key, value] of Object.entries(changedFields)) {
          if (typeof value === 'number' || typeof value === 'string') {
            await updateOption.mutateAsync({ key, value })
          }
        }
      },
    })
  const countFields = [
    {
      name: 'ticket_setting.daily_limit',
      min: 0,
      label: t('Tickets per user in 24 hours'),
      description: t(
        'Maximum number of tickets each user can open in any 24 hours, closed tickets included. 0 means no limit.'
      ),
    },
    {
      name: 'token_setting.max_user_tokens',
      min: 1,
      label: t('Maximum tokens per user'),
      description: t(
        'Maximum number of tokens each user can create. Default 1000. Setting too large may affect performance.'
      ),
    },
  ] as const
  return (
    <SettingsSection title={t('Other limits')}>
      <Form {...form}>
        <SettingsForm onSubmit={handleSubmit}>
          <SettingsPageFormActions
            onSave={handleSubmit}
            onReset={handleReset}
            isSaving={isSubmitting}
            isSaveDisabled={!isDirty}
            isResetDisabled={!isDirty}
          />
          <SettingsFormGrid>
            {countFields.map((option) => (
              <FormField
                key={option.name}
                control={form.control}
                name={option.name}
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{option.label}</FormLabel>
                    <FormControl>
                      <Input
                        {...field}
                        type='number'
                        min={option.min}
                        step={1}
                        value={field.value ?? ''}
                        onChange={(event) =>
                          field.onChange(
                            event.target.value === ''
                              ? null
                              : event.target.valueAsNumber
                          )
                        }
                      />
                    </FormControl>
                    <FormDescription>{option.description}</FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
            ))}
            <FormField
              control={form.control}
              name='invoice_setting.minimum_recharge_cny'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>
                    {t('Minimum cumulative recharge for invoices (CNY)')}
                  </FormLabel>
                  <FormControl>
                    <Input
                      type='number'
                      inputMode='decimal'
                      min={0}
                      step='0.01'
                      {...field}
                    />
                  </FormControl>
                  <FormDescription>
                    {t(
                      'Users can apply for an invoice once their eligible lifetime recharges reach this amount. Set to 0 to disable the minimum.'
                    )}
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
          </SettingsFormGrid>
        </SettingsForm>
      </Form>
    </SettingsSection>
  )
}
