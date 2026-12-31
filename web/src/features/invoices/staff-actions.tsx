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
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ClipboardPen, Save } from 'lucide-react'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { Dialog } from '@/components/dialog'
import { Button } from '@/components/ui/button'
import {
  Field,
  FieldLabel,
  FieldDescription,
  FieldError,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { Textarea } from '@/components/ui/textarea'
import { toIntlLocale } from '@/i18n/languages'

import { AdjustmentHistory } from './adjustment-history'
import { submitInvoice, type Invoice } from './api'
import { formatInvoiceAmount, invoiceCents, receiptTypes } from './form'

type ReviewValues = {
  status: 'processing' | 'issued' | 'rejected'
  note: string
  receipt: FileList
}
type AdjustmentValues = { user: string; amount: string; note: string }
export function StaffReview(props: { invoice: Invoice; onDone: () => void }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const qc = useQueryClient()
  const form = useForm<ReviewValues>({
    defaultValues: {
      status: props.invoice.status === 'pending' ? 'processing' : 'issued',
      note: '',
    },
    shouldUnregister: true,
  })
  const status = form.watch('status')
  const mutation = useMutation({
    mutationFn: async (v: ReviewValues) => {
      const data = new FormData()
      data.set('status', v.status)
      data.set('note', v.note.trim())
      if (v.status === 'issued') data.set('receipt', v.receipt[0])
      await submitInvoice(`admin/${props.invoice.id}/status`, data)
    },
    onSuccess: async () => {
      toast.success(t('Invoice application updated'))
      props.onDone()
      await qc.invalidateQueries({ queryKey: ['invoices'] })
    },
  })
  return (
    <form
      className='space-y-3 border-t pt-4'
      onSubmit={form.handleSubmit((v) => mutation.mutate(v))}
    >
      <Field>
        <FieldLabel htmlFor='review-action'>{t('Update status')}</FieldLabel>
        <NativeSelect id='review-action' {...form.register('status')}>
          {props.invoice.status === 'pending' && (
            <NativeSelectOption value='processing'>
              {t('Mark as processing')}
            </NativeSelectOption>
          )}
          <NativeSelectOption value='issued'>
            {t('Issue invoice')}
          </NativeSelectOption>
          <NativeSelectOption value='rejected'>
            {t('Reject application')}
          </NativeSelectOption>
        </NativeSelect>
        {status === 'rejected' && !!props.invoice.fee_cents && (
          <FieldDescription role='status'>
            {t(
              'Rejecting this application will refund {{amount}} to the applicant’s wallet.',
              {
                amount: formatInvoiceAmount(props.invoice.fee_cents, locale),
              }
            )}
          </FieldDescription>
        )}
      </Field>
      {status === 'issued' && (
        <Field>
          <FieldLabel htmlFor='review-receipt'>
            {t('Issued invoice')}
          </FieldLabel>
          <Input
            id='review-receipt'
            type='file'
            accept={receiptTypes.join(',')}
            {...form.register('receipt', {
              validate: (fs) => {
                const f = fs?.[0]
                return (
                  (!!f &&
                    receiptTypes.includes(f.type) &&
                    f.size > 0 &&
                    f.size <= 8 * 1024 * 1024) ||
                  t('Upload a PDF or image up to 8 MB.')
                )
              },
            })}
          />
          <FieldDescription>
            {t('Upload a PDF or image up to 8 MB.')}
          </FieldDescription>
          <FieldError errors={[form.formState.errors.receipt]} />
        </Field>
      )}
      <Field>
        <FieldLabel htmlFor='review-note'>{t('Review note')}</FieldLabel>
        <Textarea
          id='review-note'
          maxLength={1000}
          {...form.register('note', {
            validate: (v) =>
              status !== 'rejected' ||
              !!v.trim() ||
              t('Enter a reason for rejection.'),
          })}
        />
        <FieldError errors={[form.formState.errors.note]} />
      </Field>
      <Button type='submit' disabled={mutation.isPending}>
        <Save aria-hidden />
        {t('Save')}
      </Button>
    </form>
  )
}

export function AdjustmentDialog(props: { canWrite: boolean }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const [lookup, setLookup] = useState<number>()
  const form = useForm<AdjustmentValues>({
    defaultValues: { user: '', amount: '', note: '' },
  })
  const userInput = form.watch('user')
  const validID =
    Number.isSafeInteger(Number(userInput)) &&
    Number(userInput) > 0 &&
    /^\d+$/.test(userInput)
  const mutation = useMutation({
    mutationFn: async (v: AdjustmentValues) => {
      await submitInvoice('admin/adjustments', {
        user_id: Number(v.user),
        amount_cents: invoiceCents(v.amount),
        note: v.note.trim(),
      })
    },
    onSuccess: async (_, v) => {
      toast.success(t('Invoice balance adjusted'))
      form.reset({ user: v.user, amount: '', note: '' })
      setLookup(Number(v.user))
      await qc.invalidateQueries({ queryKey: ['invoices'] })
    },
  })
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        setOpen(v)
        if (!v) {
          form.reset()
          setLookup(undefined)
        }
      }}
      trigger={
        <Button variant='outline'>
          <ClipboardPen aria-hidden />
          {t('Invoice adjustments')}
        </Button>
      }
      title={t('Invoice adjustments')}
    >
      <form
        className='space-y-4'
        onSubmit={form.handleSubmit((v) => mutation.mutate(v))}
      >
        <Field>
          <FieldLabel htmlFor='adjust-user'>{t('User ID')}</FieldLabel>
          <div className='flex gap-2'>
            <Input
              id='adjust-user'
              inputMode='numeric'
              {...form.register('user', {
                validate: () => validID || t('Enter a valid user ID.'),
              })}
            />
            <Button
              type='button'
              variant='outline'
              disabled={!validID}
              onClick={() => setLookup(Number(userInput))}
            >
              {t('View history')}
            </Button>
          </div>
          <FieldError errors={[form.formState.errors.user]} />
        </Field>
        {lookup === Number(userInput) && (
          <AdjustmentHistory key={lookup} userId={lookup} />
        )}
        {props.canWrite && (
          <>
            <Field>
              <FieldLabel htmlFor='adjust-amount'>
                {t('Adjustment amount (CNY)')}
              </FieldLabel>
              <Input
                id='adjust-amount'
                inputMode='text'
                placeholder='-100.00'
                {...form.register('amount', {
                  validate: (v) => {
                    const cents = invoiceCents(v)
                    return (
                      (Number.isSafeInteger(cents) && cents !== 0) ||
                      t('Enter a nonzero amount with up to two decimals.')
                    )
                  },
                })}
              />
              <FieldDescription>
                {t(
                  'Only deduct past invoices or refunds that are not already accounted for. This adjustment does not change the wallet balance.'
                )}
              </FieldDescription>
              <FieldError errors={[form.formState.errors.amount]} />
            </Field>
            <Field>
              <FieldLabel htmlFor='adjust-note'>{t('Reason')}</FieldLabel>
              <Textarea
                id='adjust-note'
                maxLength={1000}
                {...form.register('note', {
                  validate: (v) => !!v.trim() || t('Please enter a reason.'),
                })}
              />
              <FieldError errors={[form.formState.errors.note]} />
            </Field>
            <Button type='submit' disabled={mutation.isPending || !validID}>
              {t('Save adjustment')}
            </Button>
          </>
        )}
      </form>
    </Dialog>
  )
}
