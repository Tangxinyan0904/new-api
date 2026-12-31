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

import { invoiceCents } from '../form'

export const invoicePolicyKey = 'invoice_setting.application_policy'

export const savedInvoicePolicy = z.object({
  fee_enabled: z.boolean(),
  fees: z.object({
    lower_cents: z.int().positive(),
    upper_cents: z.int().positive(),
    first_fee_cents: z.int().nonnegative(),
    second_fee_cents: z.int().nonnegative(),
    rate_bps: z.int().min(0).max(10000),
  }),
  agreement_enabled: z.boolean(),
  agreement: z.string(),
})
export type InvoicePolicy = z.infer<typeof savedInvoicePolicy>

export function invoiceSettingsSchema(t: TFunction) {
  const amount = z
    .string()
    .refine(
      (value) => invoiceCents(value) >= 0,
      t('Enter a non-negative CNY amount with at most two decimal places')
    )
  return z
    .object({
      feeEnabled: z.boolean(),
      lower: amount,
      upper: amount,
      firstFee: amount,
      secondFee: amount,
      rate: z.string().refine((value) => {
        const bps = invoiceCents(value)
        return bps >= 0 && bps <= 10000
      }, t('Enter a percentage from 0 to 100 with up to two decimal places.')),
      agreementEnabled: z.boolean(),
      agreement: z.string(),
    })
    .refine(
      (v) =>
        invoiceCents(v.lower) > 0 &&
        invoiceCents(v.lower) < invoiceCents(v.upper),
      {
        path: ['lower'],
        message: t(
          'The first invoice threshold must be positive and lower than the second.'
        ),
      }
    )
    .refine(
      (v) =>
        (!v.agreementEnabled || v.agreement.trim().length > 0) &&
        [...v.agreement].length <= 4000,
      {
        path: ['agreement'],
        message: t('Enter an invoice agreement of up to 4,000 characters.'),
      }
    )
}
export type InvoiceSettingsValues = z.infer<
  ReturnType<typeof invoiceSettingsSchema>
>
