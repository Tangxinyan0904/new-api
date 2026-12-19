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
import { z } from 'zod'

const amounts = z.record(z.string(), z.number().finite().nonnegative())
const snapshotSchema = z.object({
  groups: amounts,
  models: z.record(
    z.string(),
    z.object({
      groups: z.array(z.string()),
      prices: amounts,
      rule: z.string().nullable(),
    })
  ),
})
const recordSchema = z.object({
  snapshot: snapshotSchema,
  tag: z
    .string()
    .regex(/^(W\/)?"[\da-f]{64}"$/)
    .optional()
    .catch(undefined),
  recordedAt: z.number().int().nonnegative(),
})

export type PriceSnapshot = z.infer<typeof snapshotSchema>
export type PriceRecord = z.infer<typeof recordSchema>

export function priceRecordKey(userId: number): string {
  return `newapi:price-notice:v1:${userId}`
}

export function readPriceRecord(userId: number): PriceRecord | undefined {
  try {
    const raw = localStorage.getItem(priceRecordKey(userId))
    if (raw) return recordSchema.parse(JSON.parse(raw))
  } catch {
    // A corrupt or unavailable browser store is equivalent to the first visit.
  }
}

export function savePriceRecord(userId: number, record: PriceRecord): void {
  try {
    const stored = readPriceRecord(userId)
    if (stored && stored.recordedAt > record.recordedAt) return
    localStorage.setItem(priceRecordKey(userId), JSON.stringify(record))
  } catch {
    // Storage quotas and private mode must not interrupt the site.
  }
}
