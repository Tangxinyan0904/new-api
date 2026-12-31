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
import { useTranslation } from 'react-i18next'

import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

import type { InvoiceFeeSchedule } from './api'
import { formatInvoiceAmount, formatInvoiceRate } from './form'

export function InvoiceFees(props: {
  fees: InvoiceFeeSchedule
  amount: number
  fee: number
  rate?: number
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const fees = props.fees
  const fee = props.fee
  const lower = formatInvoiceAmount(fees.lower_cents, locale)
  const upper = formatInvoiceAmount(fees.upper_cents, locale)
  const tiers = [
    {
      label: t('Below {{lower}}', { lower }),
      charge: formatInvoiceAmount(fees.first_fee_cents, locale),
      active: props.amount < fees.lower_cents,
    },
    {
      label: t('{{lower}} to {{upper}} inclusive', { lower, upper }),
      charge: formatInvoiceAmount(fees.second_fee_cents, locale),
      active:
        props.amount >= fees.lower_cents && props.amount <= fees.upper_cents,
    },
    {
      label: t('Above {{upper}}', { upper }),
      charge: t('{{rate}}% of the full amount', {
        rate: formatNumber(fees.rate_bps / 100, locale),
      }),
      active: props.amount > fees.upper_cents,
    },
  ]
  return (
    <section
      aria-label={t('Invoice fee')}
      className='bg-muted/25 space-y-3 rounded-xl border p-3'
    >
      <div className='flex flex-wrap items-center justify-between gap-2 text-sm font-medium'>
        <span>{t('Invoice fee')}</span>
        <output className='text-primary text-base font-semibold tabular-nums'>
          {Number.isFinite(fee) ? formatInvoiceAmount(fee, locale) : '—'}
        </output>
      </div>
      <dl className='grid gap-1.5 text-xs sm:grid-cols-3'>
        {tiers.map((tier) => {
          const selected = Number.isFinite(fee) && tier.active
          return (
            <div
              key={tier.label}
              aria-current={selected || undefined}
              className={cn(
                'flex flex-wrap items-center justify-between gap-1 rounded-lg border px-2.5 py-2 sm:flex-col sm:items-start',
                selected
                  ? 'border-primary/50 bg-primary/5 text-primary'
                  : 'bg-background text-muted-foreground'
              )}
            >
              <dt>{tier.label}</dt>
              <dd className='font-semibold tabular-nums'>{tier.charge}</dd>
            </div>
          )
        })}
      </dl>
      <p className='text-muted-foreground text-xs leading-5'>
        {t(
          'The fee is deducted from your wallet on submission and fully refunded if rejected.'
        )}
        {props.rate && (
          <>
            {' '}
            {t('Invoice exchange rate (CNY per USD)')}{' '}
            {formatInvoiceRate(props.rate, locale)}
          </>
        )}
      </p>
    </section>
  )
}
