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
import { cn } from '@/lib/utils'

import type { InvoiceSummary } from './api'
import { formatInvoiceAmount } from './form'

export function InvoiceAllowance(props: {
  summary: InvoiceSummary
  compact?: boolean
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const amounts = [
    [t('Total consumption (CNY)'), props.summary.consumed_cents],
    [t('Invoice adjustments'), props.summary.adjustment_cents],
    [t('Under review'), props.summary.reserved_cents],
    [t('Issued'), props.summary.issued_cents],
  ] as const

  return (
    <section aria-label={t('Available to invoice')} className='space-y-2'>
      <div>
        <div className='text-muted-foreground text-sm'>
          {t('Available to invoice')}
        </div>
        <strong
          className={cn(
            'tracking-tight tabular-nums',
            props.compact ? 'text-xl' : 'text-3xl'
          )}
        >
          {formatInvoiceAmount(props.summary.available_cents, locale)}
        </strong>
      </div>
      <dl className='flex flex-wrap gap-x-5 gap-y-1 text-xs'>
        {amounts.map(([label, cents]) => (
          <div key={label} className='flex gap-1'>
            <dt className='text-muted-foreground'>{label}</dt>
            <dd className='font-medium tabular-nums'>
              {formatInvoiceAmount(cents, locale)}
            </dd>
          </div>
        ))}
      </dl>
      <p className='text-muted-foreground text-xs'>
        {t(
          'Consumption is converted to CNY at the current invoice exchange rate. The available amount includes invoice adjustments and excludes amounts under review or already invoiced.'
        )}
      </p>
    </section>
  )
}
