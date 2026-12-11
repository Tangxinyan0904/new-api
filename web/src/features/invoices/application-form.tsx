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
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type { z } from 'zod'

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
import { toIntlLocale } from '@/i18n/languages'
import { formatDateStr } from '@/lib/format'
import { handleServerError } from '@/lib/handle-server-error'

import { submitInvoice, type InvoiceSummary } from './api'
import {
  formatInvoiceAmount,
  imageTypes,
  invoiceCents,
  invoiceFormSchema,
} from './form'

export function ApplicationForm(props: { summary: InvoiceSummary }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const s = props.summary
  const belowMinimum = s.recharge_shortfall_cents > 0
  const qc = useQueryClient()
  const schema = invoiceFormSchema(s.available_cents, t)
  const form = useForm<z.infer<typeof schema>>({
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
    mutationFn: async (values: z.infer<typeof schema>) => {
      const data = new FormData()
      data.set('amount_cents', String(invoiceCents(values.amount)))
      data.set('expected_date', values.expected_date)
      data.set('contact', values.contact)
      data.set('details', values.details)
      for (const f of values.files) data.append('files', f)
      await submitInvoice('self', data)
    },
    onSuccess: async () => {
      form.reset()
      toast.success(t('Invoice application submitted'))
      await qc.invalidateQueries({ queryKey: ['invoices'] })
    },
    onError: (error) => {
      handleServerError(error)
      void qc.invalidateQueries({ queryKey: ['invoices', 'summary'] })
    },
    throwOnError: false,
  })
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
        <div>
          <div className='text-muted-foreground text-sm'>
            {t('Available to invoice')}
          </div>
          <strong className='text-3xl tracking-tight tabular-nums'>
            {formatInvoiceAmount(s.available_cents, locale)}
          </strong>
        </div>
        <dl className='flex flex-wrap gap-x-5 gap-y-1 text-xs'>
          {[
            [t('Paid top-ups'), s.paid_cents],
            [t('Admin credits'), s.manual_cents],
            [t('Invoice adjustments'), s.adjustment_cents],
            [t('Under review'), s.reserved_cents],
            [t('Issued'), s.issued_cents],
          ].map(([label, value]) => (
            <div key={label} className='flex gap-1'>
              <dt className='text-muted-foreground'>{label}</dt>
              <dd className='font-medium tabular-nums'>
                {formatInvoiceAmount(Number(value), locale)}
              </dd>
            </div>
          ))}
        </dl>
        <p className='text-muted-foreground text-xs'>
          {t(
            'Includes paid CNY Epay top-ups and eligible admin credits. Gifts and subscriptions are excluded.'
          )}
        </p>
        {s.minimum_recharge_cents > 0 && (
          <p className='text-muted-foreground text-xs'>
            {t(
              'Invoice applications require {{minimum}} in total eligible top-ups.',
              {
                minimum: formatInvoiceAmount(s.minimum_recharge_cents, locale),
              }
            )}
          </p>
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
        onSubmit={form.handleSubmit((v) => {
          if (!belowMinimum) mutation.mutate(v)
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
                  form.setValue(
                    'amount',
                    String(s.available_cents)
                      .padStart(3, '0')
                      .replace(/(\d{2})$/, '.$1'),
                    { shouldValidate: true }
                  )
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
              belowMinimum || s.available_cents <= 0 || mutation.isPending
            }
          >
            <Send aria-hidden />
            {t('Submit application')}
          </Button>
        </div>
      </form>
    </TitledCard>
  )
}
