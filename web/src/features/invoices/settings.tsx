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
import { Save, Settings2 } from 'lucide-react'
import { useState } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { SettingsSwitchField } from '@/features/system-settings/components/settings-form-layout'
import { useSystemOptions } from '@/features/system-settings/hooks/use-system-options'
import { useUpdateOption } from '@/features/system-settings/hooks/use-update-option'
import { safeJsonParse } from '@/features/system-settings/utils/json-parser'
import { toIntlLocale } from '@/i18n/languages'

import { invoiceCents, invoiceDecimal, formatInvoiceRate } from './form'
import {
  invoicePolicyKey,
  invoiceSettingsSchema,
  savedInvoicePolicy,
  type InvoicePolicy,
  type InvoiceSettingsValues,
} from './lib/settings'

export function InvoiceSettingsDialog() {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const query = useSystemOptions(open)
  const update = useUpdateOption()
  const client = useQueryClient()
  const options = query.data?.data
  const raw = options?.find((o) => o.key === invoicePolicyKey)?.value
  const rate = Number(
    options?.find((o) => o.key === 'invoice_setting.admin_credit_cny_per_usd')
      ?.value
  )
  const policy = savedInvoicePolicy.safeParse(
    safeJsonParse(raw, { silent: true })
  )
  const ready = !query.isError && policy.success

  function save(values: InvoiceSettingsValues) {
    if (update.isPending) return
    const next: InvoicePolicy = {
      fee_enabled: values.feeEnabled,
      fees: {
        lower_cents: invoiceCents(values.lower),
        upper_cents: invoiceCents(values.upper),
        first_fee_cents: invoiceCents(values.firstFee),
        second_fee_cents: invoiceCents(values.secondFee),
        rate_bps: invoiceCents(values.rate),
      },
      agreement_enabled: values.agreementEnabled,
      agreement: values.agreement,
    }
    update.mutate(
      { key: invoicePolicyKey, value: JSON.stringify(next) },
      {
        onSuccess: () => {
          setOpen(false)
          void client.invalidateQueries({ queryKey: ['invoices', 'summary'] })
        },
      }
    )
  }

  let content = <LoadingState />
  if (ready) {
    content = (
      <InvoiceSettingsForm
        policy={policy.data}
        rate={rate}
        onSave={save}
        saving={update.isPending}
      />
    )
  } else if (!query.isPending) {
    content = (
      <ErrorState
        title={t('Invalid invoice settings')}
        onRetry={() => void query.refetch()}
      />
    )
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!update.isPending) setOpen(value)
      }}
      trigger={
        <Button variant='outline'>
          <Settings2 aria-hidden />
          {t('Invoice settings')}
        </Button>
      }
      title={t('Invoice settings')}
      footer={
        <>
          <Button
            variant='outline'
            disabled={update.isPending}
            onClick={() => setOpen(false)}
          >
            {t('Cancel')}
          </Button>
          <Button
            type='submit'
            form='invoice-settings'
            disabled={!ready || update.isPending}
          >
            <Save aria-hidden />
            {t('Save')}
          </Button>
        </>
      }
    >
      {open && content}
    </Dialog>
  )
}

function InvoiceSettingsForm(props: {
  policy: InvoicePolicy
  rate: number
  saving: boolean
  onSave: (values: InvoiceSettingsValues) => void
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const fees = props.policy.fees
  const form = useForm<InvoiceSettingsValues>({
    resolver: zodResolver(invoiceSettingsSchema(t)),
    defaultValues: {
      feeEnabled: props.policy.fee_enabled,
      lower: invoiceDecimal(fees.lower_cents),
      upper: invoiceDecimal(fees.upper_cents),
      firstFee: invoiceDecimal(fees.first_fee_cents),
      secondFee: invoiceDecimal(fees.second_fee_cents),
      rate: invoiceDecimal(fees.rate_bps),
      agreementEnabled: props.policy.agreement_enabled,
      agreement: props.policy.agreement,
    },
  })
  const errors = form.formState.errors
  return (
    <form
      id='invoice-settings'
      noValidate
      onSubmit={form.handleSubmit(props.onSave)}
      className='space-y-4'
    >
      <Controller
        name='feeEnabled'
        control={form.control}
        render={({ field }) => (
          <SettingsSwitchField
            className='py-0'
            controlId='charge-invoice-fee'
            label={t('Charge an invoice fee')}
            description={t(
              'The fee is deducted from your wallet on submission and fully refunded if rejected.'
            )}
            checked={field.value}
            onCheckedChange={field.onChange}
            disabled={props.saving}
          />
        )}
      />
      <div className='grid gap-3 sm:grid-cols-2'>
        {(
          [
            ['lower', t('First threshold (CNY)')],
            ['firstFee', t('Fixed fee below the first threshold (CNY)')],
            ['upper', t('Second threshold (CNY)')],
            ['secondFee', t('Fixed fee between thresholds, inclusive (CNY)')],
            ['rate', t('Rate above the second threshold (%)')],
          ] as const
        ).map(([name, label]) => (
          <Field key={name}>
            <FieldLabel htmlFor={`invoice-${name}`}>{label}</FieldLabel>
            <Input
              id={`invoice-${name}`}
              inputMode='decimal'
              aria-invalid={!!errors[name]}
              disabled={props.saving}
              {...form.register(name)}
            />
            <FieldError errors={[errors[name]]} />
          </Field>
        ))}
        <div className='text-muted-foreground flex flex-col justify-center gap-1 text-xs leading-5'>
          <p>
            {t(
              'Above the second threshold, the rate applies to the full invoice amount.'
            )}
          </p>
          {Number.isFinite(props.rate) && (
            <p>
              {t('Invoice exchange rate (CNY per USD)')}{' '}
              <strong className='text-foreground tabular-nums'>
                {formatInvoiceRate(props.rate, locale)}
              </strong>
            </p>
          )}
        </div>
      </div>
      <Controller
        name='agreementEnabled'
        control={form.control}
        render={({ field }) => (
          <SettingsSwitchField
            className='border-t pt-4 pb-0'
            controlId='require-invoice-agreement'
            label={t('Require invoice agreement confirmation')}
            description={t(
              'Applicants must type the confirmation sentence before submitting.'
            )}
            checked={field.value}
            onCheckedChange={field.onChange}
            disabled={props.saving}
          />
        )}
      />
      <Field>
        <FieldLabel htmlFor='invoice-agreement'>
          {t('Invoice agreement')}
        </FieldLabel>
        <Textarea
          id='invoice-agreement'
          aria-invalid={!!errors.agreement}
          className='field-sizing-fixed h-52 leading-6 sm:h-64'
          disabled={props.saving}
          {...form.register('agreement')}
        />
        <FieldError errors={[errors.agreement]} />
      </Field>
    </form>
  )
}
