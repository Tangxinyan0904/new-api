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
import type { TFunction } from 'i18next'
import { z } from 'zod'

import type { InvoiceFeeSchedule, InvoiceStatus } from './api'

export const imageTypes = ['image/png', 'image/jpeg', 'image/webp']
export const receiptTypes = ['application/pdf', ...imageTypes]
export function invoiceCents(value: string): number {
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(value.trim())
  if (!match) return Number.NaN
  const cents = Number(match[2] + (match[3] ?? '').padEnd(2, '0'))
  if (!Number.isSafeInteger(cents)) return Number.NaN
  return match[1] ? -cents : cents
}
export function invoiceDecimal(cents: number): string {
  return String(cents)
    .padStart(3, '0')
    .replace(/(\d{2})$/, '.$1')
}

// The percentage applies to the full amount. Keep the intermediate product
// exact even at the largest supported amount and round half a cent up.
export function invoiceFeeCents(
  amount: number,
  fees: InvoiceFeeSchedule
): number {
  if (!Number.isSafeInteger(amount) || amount <= 0) return Number.NaN
  if (amount < fees.lower_cents) return fees.first_fee_cents
  if (amount <= fees.upper_cents) return fees.second_fee_cents
  return Number((BigInt(amount) * BigInt(fees.rate_bps) + 5000n) / 10000n)
}

// Unlike monetary amounts, admin-configured rates may have more than two decimals.
export function formatInvoiceRate(
  rate: number,
  locale: string | undefined
): string {
  return new Intl.NumberFormat(locale, {
    maximumSignificantDigits: 17,
    useGrouping: false,
  }).format(rate)
}

export function invoiceFormSchema(available: number, t: TFunction) {
  return z
    .object({
      amount: z
        .string()
        .refine(
          (v) => invoiceCents(v) > 0 && invoiceCents(v) <= available,
          t('Enter an amount within the available invoice balance.')
        ),
      expected_date: z.iso.date(t('Select a valid date.')),
      contact: z
        .string()
        .trim()
        .min(1, t('Please enter a contact method.'))
        .max(256),
      details: z.string().trim().max(4000),
      files: z
        .array(z.instanceof(File))
        .max(4, t('Attach up to four images, 1 MB each.'))
        .refine(
          (fs) =>
            fs.every(
              (f) =>
                imageTypes.includes(f.type) &&
                f.size > 0 &&
                f.size <= 1024 * 1024
            ),
          t('Attach up to four images, 1 MB each.')
        ),
    })
    .refine((v) => v.details.length > 0 || v.files.length > 0, {
      path: ['details'],
      message: t('Enter your invoice details or attach a supporting image.'),
    })
}
export function statusLabel(status: InvoiceStatus, t: TFunction) {
  switch (status) {
    case 'pending':
      return t('Pending')
    case 'processing':
      return t('Processing')
    case 'issued':
      return t('Issued')
    case 'rejected':
      return t('Rejected')
  }
}
export function formatInvoiceAmount(cents: number, locale: string | undefined) {
  // Invoice amounts are always settled in CNY, independent of wallet display settings.
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'CNY',
    currencyDisplay: 'narrowSymbol',
  }).format(cents / 100)
}
