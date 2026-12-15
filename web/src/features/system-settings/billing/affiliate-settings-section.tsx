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
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState, type ChangeEvent } from 'react'
import type { Resolver } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import * as z from 'zod'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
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
  validActivityCap,
  hasAtMostTwoDecimals,
} from '@/features/activities/rewards'
import { activityWindowValid } from '@/features/activities/schedule'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber, formatQuota, parseQuotaFromDollars } from '@/lib/format'
import { handleServerError } from '@/lib/handle-server-error'
import { requireServerSuccess } from '@/lib/server-error-message'

import { updateAffiliateOptions } from '../api'
import {
  ActivityTimeFields,
  ActivityCapField,
} from '../components/activity-fields'
import { FormDirtyIndicator } from '../components/form-dirty-indicator'
import { FormNavigationGuard } from '../components/form-navigation-guard'
import {
  SettingsForm,
  SettingsFormGrid,
  SettingsFormGridItem,
  SettingsSwitchContent,
  SettingsSwitchItem,
} from '../components/settings-form-layout'
import { SettingsPageFormActions } from '../components/settings-page-context'
import { SettingsSection } from '../components/settings-section'
import { useSettingsForm } from '../hooks/use-settings-form'
import type { AffiliateOptionsRequest } from '../types'

const affiliateSchema = z
  .object({
    starts_at: z.number().int().nonnegative(),
    ends_at: z.number().int().nonnegative(),
    period: z.number().int().nonnegative(),
    cap_amount: z
      .string()
      .refine(validActivityCap, 'Enter a valid non-negative amount.'),
    rebate_enabled: z.boolean(),
    rebate_rate_percent: z.coerce
      .number()
      .min(0)
      .max(100)
      .refine(hasAtMostTwoDecimals, {
        message: 'Use at most two decimal places',
      }),
    min_transfer_quota: z.coerce.number().int().min(0),
    daily_request_limit: z.coerce.number().int().min(0).max(100),
    require_approval: z.boolean(),
    forfeit_on_reject: z.boolean(),
    quota_for_inviter: z.coerce.number().int().min(0),
    quota_for_invitee: z.coerce.number().int().min(0),
  })
  .refine(activityWindowValid, {
    message: 'The activity end time must be later than its start time.',
    path: ['ends_at'],
  })

export type AffiliateSettingsFormValues = z.infer<typeof affiliateSchema>
type NumberInputValue = number | ''

type AffiliateSettingsSectionProps = {
  defaultValues: AffiliateSettingsFormValues
  complianceConfirmed?: boolean
}

export function AffiliateSettingsSection({
  defaultValues,
  complianceConfirmed = true,
}: AffiliateSettingsSectionProps) {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const [newPeriod, setNewPeriod] =
    useState<AffiliateSettingsFormValues | null>(null)
  const saveOptions = useMutation({
    mutationFn: async (request: AffiliateOptionsRequest) =>
      requireServerSuccess(await updateAffiliateOptions(request)),
    onSuccess: async () => {
      setNewPeriod(null)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['system-options'] }),
        queryClient.invalidateQueries({ queryKey: ['activity-center'] }),
      ])
      toast.success(t('Setting updated successfully'))
    },
    onError: (error) => handleServerError(error, t('Failed to update setting')),
  })
  const toRequest = (
    { cap_amount, ...settings }: AffiliateSettingsFormValues,
    startNewPeriod: boolean
  ): AffiliateOptionsRequest => ({
    ...settings,
    invitee_cap_quota: parseQuotaFromDollars(Number(cap_amount)),
    start_new_period: startNewPeriod,
  })

  const handleNumberChange =
    (onChange: (value: NumberInputValue) => void) =>
    (event: ChangeEvent<HTMLInputElement>) => {
      const value = event.currentTarget.valueAsNumber
      onChange(Number.isNaN(value) ? '' : value)
    }

  const { form, handleSubmit, isDirty, isSubmitting } =
    useSettingsForm<AffiliateSettingsFormValues>({
      resolver: zodResolver(affiliateSchema) as Resolver<
        AffiliateSettingsFormValues,
        unknown,
        AffiliateSettingsFormValues
      >,
      defaultValues,
      onSubmit: async (data) => {
        await saveOptions.mutateAsync(toRequest(data, false))
      },
    })
  // Failed saves are shown by the mutation and must leave the form dirty.
  const save = () => handleSubmit().catch(() => undefined)
  const period = formatNumber(
    Math.max(1, defaultValues.period),
    toIntlLocale(i18n.resolvedLanguage || i18n.language)
  )

  const renderNumberField = (
    name:
      | 'rebate_rate_percent'
      | 'min_transfer_quota'
      | 'daily_request_limit'
      | 'quota_for_inviter'
      | 'quota_for_invitee',
    label: string,
    describe: (value: NumberInputValue) => string,
    step?: string
  ) => (
    <FormField
      control={form.control}
      name={name}
      render={({ field }) => (
        <FormItem>
          <FormLabel>{label}</FormLabel>
          <FormControl>
            <Input
              type='number'
              inputMode='decimal'
              step={step}
              min={0}
              value={field.value ?? ''}
              onChange={handleNumberChange(field.onChange)}
              name={field.name}
              onBlur={field.onBlur}
              ref={field.ref}
            />
          </FormControl>
          <FormDescription>{describe(field.value)}</FormDescription>
          <FormMessage />
        </FormItem>
      )}
    />
  )

  const renderSwitchField = (
    name: 'rebate_enabled' | 'require_approval' | 'forfeit_on_reject',
    label: string,
    description: string
  ) => (
    <SettingsFormGridItem span='full'>
      <FormField
        control={form.control}
        name={name}
        render={({ field }) => (
          <SettingsSwitchItem>
            <SettingsSwitchContent>
              <FormLabel>{label}</FormLabel>
              <FormDescription>{description}</FormDescription>
            </SettingsSwitchContent>
            <FormControl>
              <Switch
                checked={field.value}
                onCheckedChange={field.onChange}
                disabled={saveOptions.isPending}
              />
            </FormControl>
          </SettingsSwitchItem>
        )}
      />
    </SettingsFormGridItem>
  )

  const quotaPreview = (value: NumberInputValue) =>
    formatQuota(value === '' ? 0 : value)

  return (
    <SettingsSection title={t('Invitation Rebate')}>
      <FormNavigationGuard when={isDirty} />

      {!complianceConfirmed ? (
        <Alert variant='destructive'>
          <AlertDescription>
            {t(
              'Non-zero invitation rewards require compliance confirmation in Payment Gateway settings.'
            )}
          </AlertDescription>
        </Alert>
      ) : null}

      <Form {...form}>
        <SettingsForm
          onSubmit={(event) => {
            event.preventDefault()
            void save()
          }}
          noValidate
        >
          <SettingsPageFormActions
            onSave={save}
            isSaving={saveOptions.isPending || isSubmitting}
          />
          <FormDirtyIndicator isDirty={isDirty} />
          <SettingsFormGrid>
            {renderSwitchField(
              'rebate_enabled',
              t('Enable Recharge Rebate'),
              t(
                'Only completed top-ups during the activity earn rebates. Registration bonuses and transfers of earned rewards stay available.'
              )
            )}
          </SettingsFormGrid>
          <ActivityTimeFields disabled={saveOptions.isPending} />
          <SettingsFormGrid className='items-start'>
            {renderNumberField(
              'rebate_rate_percent',
              t('Rebate Rate (%)'),
              () =>
                t(
                  'Percentage of invited users credited recharge paid to the inviter. A new rate only applies to top-ups completed after saving.'
                ),
              '0.01'
            )}
            <ActivityCapField
              label={t('Rebate cap per friend per period')}
              disabled={saveOptions.isPending}
            />
            <SettingsFormGridItem span='full'>
              <div className='flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3'>
                <div className='min-w-0 flex-1 space-y-1'>
                  <p className='text-sm font-medium'>
                    {t('Period {{period}}', { period })}
                  </p>
                  <p className='text-muted-foreground text-sm'>
                    {t(
                      'Pausing, extending or editing the rate keeps each friend’s used allowance. Only starting a new period resets it.'
                    )}
                  </p>
                </div>
                <Button
                  type='button'
                  variant='outline'
                  disabled={saveOptions.isPending || isSubmitting}
                  onClick={form.handleSubmit((data) => setNewPeriod(data))}
                >
                  {t('Start a new period')}
                </Button>
              </div>
            </SettingsFormGridItem>

            {renderNumberField(
              'min_transfer_quota',
              t('Minimum Transfer Amount'),
              (value) =>
                t(
                  'Smallest amount per transfer request ({{formattedQuota}}). 0 means no minimum.',
                  { formattedQuota: quotaPreview(value) }
                )
            )}

            {renderNumberField(
              'daily_request_limit',
              t('Daily Transfer Requests'),
              () =>
                t(
                  'Maximum transfer requests per user per day. 0 means unlimited.'
                )
            )}

            {renderSwitchField(
              'require_approval',
              t('Require Administrator Approval'),
              t(
                'When disabled, transfer requests are credited to the user balance immediately.'
              )
            )}

            {renderSwitchField(
              'forfeit_on_reject',
              t('Forfeit Rewards on Rejection'),
              t(
                'When enabled, a rejected request permanently consumes its amount. When disabled, the amount becomes available to request again.'
              )
            )}

            {renderNumberField(
              'quota_for_inviter',
              t('Inviter Reward'),
              (value) =>
                t(
                  'Quota given to users who invite others ({{formattedQuota}})',
                  { formattedQuota: quotaPreview(value) }
                )
            )}

            {renderNumberField(
              'quota_for_invitee',
              t('Invitee Reward'),
              (value) =>
                t('Quota given to invited users ({{formattedQuota}})', {
                  formattedQuota: quotaPreview(value),
                })
            )}
          </SettingsFormGrid>
        </SettingsForm>
      </Form>
      <ConfirmDialog
        open={newPeriod !== null}
        onOpenChange={(open) => {
          if (!open) setNewPeriod(null)
        }}
        title={t('Start a new invitation period?')}
        desc={t(
          'This saves the form and resets each friend’s rebate cap. Only future eligible top-ups count. Past orders and earned rewards stay unchanged.'
        )}
        confirmText={t('Start a new period')}
        isLoading={saveOptions.isPending}
        handleConfirm={() => {
          if (newPeriod) saveOptions.mutate(toRequest(newPeriod, true))
        }}
      />
    </SettingsSection>
  )
}
