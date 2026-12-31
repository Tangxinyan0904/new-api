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
import { ReceiptText, Send, ShieldCheck, X } from 'lucide-react'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type { z } from 'zod'

import { RiskAcknowledgementDialog } from '@/components/risk-acknowledgement-dialog'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { TitledCard } from '@/components/ui/titled-card'
import { refreshBalance } from '@/features/wallet/lib/refresh-balance'
import { toIntlLocale } from '@/i18n/languages'
import { formatDateStr } from '@/lib/format'
import { handleServerError } from '@/lib/handle-server-error'
import { getServerErrorStatus } from '@/lib/server-error-message'

import { submitInvoice, type InvoiceSummary, type InvoiceTerms } from './api'
import {
  formatInvoiceAmount,
  imageTypes,
  invoiceCents,
  invoiceDecimal,
  invoiceFeeCents,
  invoiceFormSchema,
} from './form'
import { InvoiceAllowance } from './invoice-allowance'
import { InvoiceFees } from './invoice-fees'

type InvoiceValues = z.infer<ReturnType<typeof invoiceFormSchema>>
type Application = {
  values: InvoiceValues
  terms?: InvoiceTerms
  fee: number
  confirmation?: string
}

export function ApplicationForm(props: { summary: InvoiceSummary }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const s = props.summary
  const belowMinimum = s.recharge_shortfall_cents > 0
  const qc = useQueryClient()
  const schema = invoiceFormSchema(s.available_cents, t)
  const [pending, setPending] = useState<Application>()
  const [retryId, setRetryId] = useState<string>()
  const form = useForm<InvoiceValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      amount: '',
      expected_date: formatDateStr(new Date()),
      contact: '',
      details: '',
      files: [],
    },
  })
  const mutation = useMutation({
    mutationFn: async ({ values, terms, fee, confirmation }: Application) => {
      const data = new FormData()
      data.set('amount_cents', String(invoiceCents(values.amount)))
      data.set('expected_date', values.expected_date)
      data.set('contact', values.contact)
      data.set('details', values.details)
      if (terms) {
        data.set('terms_revision', terms.revision)
        data.set('submission_id', terms.submission_id)
        data.set('fee_cents', String(fee))
        if (confirmation) data.set('confirmation', confirmation)
      }
      for (const f of values.files) data.append('files', f)
      await submitInvoice('self', data)
    },
    onSuccess: async (_, application) => {
      setPending(undefined)
      setRetryId(undefined)
      if (application.fee > 0) void Promise.allSettled([refreshBalance()])
      form.reset()
      toast.success(t('Invoice application submitted'))
      await qc.invalidateQueries({ queryKey: ['invoices'] })
    },
    onError: (error, application) => {
      setPending(undefined)
      // A missing response can hide a committed debit. Keep this draft's ID
      // even when refreshing the history gives the form a new quote.
      const status = getServerErrorStatus(error)
      setRetryId(
        !status || status >= 500 ? application.terms?.submission_id : undefined
      )
      handleServerError(error)
      void qc.invalidateQueries({ queryKey: ['invoices'] })
    },
    throwOnError: false,
  })
  const amount = invoiceCents(form.watch('amount'))
  const fee = s.terms?.fees ? invoiceFeeCents(amount, s.terms.fees) : 0
  const insufficient =
    s.terms?.max_fee_cents != null && fee > s.terms.max_fee_cents
  const files = form.watch('files')
  const errors = form.formState.errors
  function addFiles(added: File[]) {
    const next = [
      ...new Map(
        [...files, ...added].map((file) => [
          [file.name, file.size, file.lastModified].join('|'),
          file,
        ])
      ).values(),
    ]
    if (
      next.length > 4 ||
      next.some(
        (file) =>
          !imageTypes.includes(file.type) ||
          file.size <= 0 ||
          file.size > 1024 * 1024
      )
    ) {
      form.setError('files', {
        type: 'manual',
        message: t('Attach up to four images, 1 MB each.'),
      })
      return
    }
    form.setValue('files', next, { shouldValidate: true })
  }
  return (
    <TitledCard
      title={t('Invoice application')}
      icon={<ReceiptText aria-hidden='true' />}
      disableHoverEffect
    >
      <div className='border-border mb-5 space-y-3 border-b pb-4'>
        <InvoiceAllowance summary={s} />
        {s.minimum_recharge_cents > 0 && (
          <section
            aria-label={t('Top-up eligibility')}
            className='border-border space-y-1 border-t pt-3 text-xs'
          >
            <h3 className='font-medium'>{t('Top-up eligibility')}</h3>
            <p className='text-muted-foreground'>
              {t(
                'Invoice applications require {{minimum}} in total eligible top-ups.',
                {
                  minimum: formatInvoiceAmount(
                    s.minimum_recharge_cents,
                    locale
                  ),
                }
              )}
            </p>
            <dl className='flex flex-wrap gap-x-5 gap-y-1'>
              <div className='flex gap-1'>
                <dt className='text-muted-foreground'>{t('Paid top-ups')}</dt>
                <dd className='tabular-nums'>
                  {formatInvoiceAmount(s.paid_cents, locale)}
                </dd>
              </div>
              <div className='flex gap-1'>
                <dt className='text-muted-foreground'>{t('Admin credits')}</dt>
                <dd className='tabular-nums'>
                  {formatInvoiceAmount(s.manual_cents, locale)}
                </dd>
              </div>
            </dl>
          </section>
        )}
        {belowMinimum && (
          <Alert role='status'>
            <AlertDescription>
              {t('Top up at least {{amount}} more to apply.', {
                amount: formatInvoiceAmount(s.recharge_shortfall_cents, locale),
              })}
            </AlertDescription>
          </Alert>
        )}
      </div>
      <form
        noValidate
        onSubmit={form.handleSubmit((values) => {
          if (belowMinimum || insufficient || mutation.isPending || pending) {
            return
          }
          const terms = s.terms
          if (!terms) {
            mutation.mutate({ values, fee: 0 })
            return
          }
          // Freeze the quote and agreement shown in the dialog across background refetches.
          setPending({
            values,
            terms: retryId ? { ...terms, submission_id: retryId } : terms,
            fee,
          })
        })}
        className='space-y-4'
        onPaste={(event) => {
          const images = [...event.clipboardData.files]
          if (images.length) {
            event.preventDefault()
            addFiles(images)
          }
        }}
      >
        <div className='grid gap-4 sm:grid-cols-2'>
          <Field>
            <div className='flex items-center justify-between gap-2'>
              <FieldLabel htmlFor='invoice-amount'>
                {t('Invoice amount (CNY)')}
              </FieldLabel>
              <Button
                size='xs'
                variant='ghost'
                type='button'
                disabled={!s.available_cents || mutation.isPending}
                onClick={() =>
                  form.setValue('amount', invoiceDecimal(s.available_cents), {
                    shouldValidate: true,
                  })
                }
              >
                {t('Use full amount')}
              </Button>
            </div>
            <Input
              id='invoice-amount'
              inputMode='decimal'
              placeholder='0.00'
              aria-invalid={!!errors.amount}
              {...form.register('amount')}
            />
            <FieldError errors={[errors.amount]} />
          </Field>
          <Field>
            <FieldLabel htmlFor='invoice-date'>
              {t('Requested issue date')}
            </FieldLabel>
            <Input
              id='invoice-date'
              type='date'
              aria-invalid={!!errors.expected_date}
              {...form.register('expected_date')}
            />
            <FieldError errors={[errors.expected_date]} />
          </Field>
        </div>
        {s.terms?.fees && (
          <InvoiceFees
            fees={s.terms.fees}
            amount={amount}
            fee={fee}
            rate={s.terms.cny_per_usd}
          />
        )}
        {insufficient && (
          <Alert variant='destructive'>
            <AlertDescription className='flex flex-wrap items-center justify-between gap-2'>
              {t('Insufficient wallet balance for the invoice fee.')}
              <Button
                type='button'
                size='sm'
                variant='outline'
                onClick={() =>
                  void qc.invalidateQueries({
                    queryKey: ['invoices', 'summary'],
                  })
                }
              >
                {t('Refresh')}
              </Button>
            </AlertDescription>
          </Alert>
        )}
        <Field>
          <FieldLabel htmlFor='invoice-contact'>
            {t('Contact method')}
          </FieldLabel>
          <Input
            id='invoice-contact'
            placeholder={t('Phone, WeChat, or email')}
            aria-invalid={!!errors.contact}
            {...form.register('contact')}
          />
          <FieldError errors={[errors.contact]} />
        </Field>
        <Field>
          <FieldLabel htmlFor='invoice-details'>
            {t('Invoice title and details')}
          </FieldLabel>
          <Textarea
            id='invoice-details'
            rows={5}
            placeholder={t(
              'Enter the invoice title, tax ID and any address or bank details needed.'
            )}
            aria-invalid={!!errors.details}
            {...form.register('details')}
          />
          <FieldError errors={[errors.details]} />
        </Field>
        <Field>
          <FieldLabel htmlFor='invoice-files'>
            {t('Supporting images')}
          </FieldLabel>
          <Input
            id='invoice-files'
            type='file'
            accept={imageTypes.join(',')}
            multiple
            disabled={mutation.isPending || files.length >= 4}
            onChange={(e) => {
              addFiles([...(e.currentTarget.files ?? [])])
              e.target.value = ''
            }}
          />
          <FieldDescription>
            {t('Attach up to four images, 1 MB each.')}
          </FieldDescription>
          <FieldError errors={[errors.files]} />
          {files.length > 0 && (
            <ul className='flex flex-wrap gap-2'>
              {files.map((f, i) => (
                <li
                  key={[f.name, f.size, f.lastModified].join('|')}
                  className='flex max-w-full items-center gap-1 rounded-md border px-2'
                >
                  <span className='truncate text-xs'>{f.name}</span>
                  <Button
                    type='button'
                    size='icon-xs'
                    variant='ghost'
                    aria-label={t('Remove image {{name}}', { name: f.name })}
                    onClick={() =>
                      form.setValue(
                        'files',
                        files.filter((_, index) => index !== i),
                        { shouldValidate: true }
                      )
                    }
                  >
                    <X />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </Field>
        <div className='flex flex-wrap items-center justify-between gap-3'>
          <span className='text-muted-foreground inline-flex items-center gap-1 text-xs'>
            <ShieldCheck className='size-4' aria-hidden />
            {t('Only you and authorized staff can access these files.')}
          </span>
          <Button
            type='submit'
            disabled={
              belowMinimum ||
              insufficient ||
              s.available_cents <= 0 ||
              mutation.isPending
            }
          >
            <Send aria-hidden />
            {t('Submit application')}
          </Button>
        </div>
      </form>
      {pending?.terms && (
        <RiskAcknowledgementDialog
          open
          onOpenChange={(open) => {
            if (!open && !mutation.isPending) setPending(undefined)
          }}
          title={t('Confirm invoice application')}
          requiredText={pending.terms.confirmation_text}
          exactText
          destructive={false}
          isLoading={mutation.isPending}
          confirmText={t('Confirm and submit')}
          onConfirm={(confirmation) =>
            mutation.mutate({ ...pending, confirmation })
          }
        >
          <dl className='bg-muted/40 flex flex-wrap gap-x-8 gap-y-2 rounded-lg border p-3 text-sm'>
            <div>
              <dt className='text-muted-foreground text-xs'>
                {t('Invoice amount (CNY)')}
              </dt>
              <dd className='text-lg font-semibold tabular-nums'>
                {formatInvoiceAmount(
                  invoiceCents(pending.values.amount),
                  locale
                )}
              </dd>
            </div>
            {pending.terms.fees && (
              <div>
                <dt className='text-muted-foreground text-xs'>
                  {t('Invoice fee')}
                </dt>
                <dd className='text-primary text-lg font-semibold tabular-nums'>
                  {formatInvoiceAmount(pending.fee, locale)}
                </dd>
              </div>
            )}
          </dl>
          {pending.fee > 0 && (
            <p className='text-muted-foreground text-sm'>
              {t(
                'The fee is deducted from your wallet on submission and fully refunded if rejected.'
              )}
            </p>
          )}
          {pending.terms.agreement && (
            <section className='space-y-2'>
              <h3 className='text-sm font-semibold'>
                {t('Invoice agreement')}
              </h3>
              <p className='text-sm leading-5 wrap-anywhere whitespace-pre-wrap sm:leading-6'>
                {pending.terms.agreement}
              </p>
            </section>
          )}
        </RiskAcknowledgementDialog>
      )}
    </TitledCard>
  )
}
