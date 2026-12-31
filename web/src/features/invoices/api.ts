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
import { api } from '@/lib/api'
import { requireServerSuccess } from '@/lib/server-error-message'

export type Audience = 'self' | 'admin'
export const statuses = ['pending', 'processing', 'issued', 'rejected'] as const
export type InvoiceStatus = (typeof statuses)[number]
export interface Invoice {
  id: number
  user_id: number
  amount_cents: number
  fee_cents?: number
  fee_quota?: number
  accepted_agreement?: string
  expected_date: string
  contact: string
  details: string
  note: string
  status: InvoiceStatus
  created_at: number
  updated_at: number
  attachments: { id: number; name: string; kind: 'support' | 'receipt' }[]
}
export interface InvoiceFeeSchedule {
  lower_cents: number
  upper_cents: number
  first_fee_cents: number
  second_fee_cents: number
  rate_bps: number
}
export interface InvoiceTerms {
  revision: string
  submission_id: string
  fees?: InvoiceFeeSchedule
  cny_per_usd?: number
  quota_per_usd?: number
  max_fee_cents?: number
  agreement?: string
  confirmation_text?: string
}
export interface InvoiceSummary {
  terms?: InvoiceTerms
  minimum_recharge_cents: number
  recharge_shortfall_cents: number
  consumed_cents: number
  available_cents: number
  paid_cents: number
  manual_cents: number
  adjustment_cents: number
  reserved_cents: number
  issued_cents: number
}
interface InvoicePage {
  items: Invoice[]
  total: number
}
interface Result<T> {
  success: boolean
  data: T
  message: string
}
export async function getInvoiceSummary() {
  const res = await api.get<Result<InvoiceSummary>>('/api/invoice/summary')
  return requireServerSuccess(res.data).data
}
export async function getInvoicePage(
  audience: Audience,
  page: number,
  size: number,
  status: string
) {
  const qs = new URLSearchParams({ p: String(page), page_size: String(size) })
  if (status) qs.set('status', status)
  const res = await api.get<Result<InvoicePage>>(
    `/api/invoice/${audience}?${qs}`
  )
  return requireServerSuccess(res.data).data
}
export async function submitInvoice(
  path: string,
  data: FormData | { user_id: number; amount_cents: number; note: string }
) {
  const res = await api.post<Result<unknown>>(`/api/invoice/${path}`, data)
  requireServerSuccess(res.data)
}
export async function downloadInvoiceFile(
  audience: Audience,
  id: number,
  file: Invoice['attachments'][number]
) {
  const res = await api.get<Blob>(
    `/api/invoice/${audience}/${id}/files/${file.id}`,
    { responseType: 'blob' }
  )
  if (
    !['application/pdf', 'image/png', 'image/jpeg', 'image/webp'].includes(
      res.data.type.split(';')[0]
    )
  ) {
    throw new Error('Unable to download this file')
  }
  const url = URL.createObjectURL(res.data)
  const link = document.createElement('a')
  link.href = url
  link.download = file.name
  document.body.appendChild(link)
  try {
    link.click()
  } finally {
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}
