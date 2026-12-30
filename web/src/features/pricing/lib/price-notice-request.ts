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

import { api } from '@/lib/api'
import { requireServerSuccess } from '@/lib/server-error-message'
import { readPriceRecord, type PriceRecord } from '@/stores/price-notice-store'

import type { PriceChanges } from './price-notice'

const amount = z.number().finite().nonnegative()
const text = z.union([z.string(), z.record(z.string(), z.string())])
const usage = z.record(
  z.string(),
  z.object({
    type: z.enum(['number', 'boolean']).optional(),
    unit: z.enum(['second', 'count', 'token', 'credit']).optional(),
    unitLabel: text.optional(),
    description: text.optional(),
    enum: z.array(z.string()).optional(),
    enumLabels: z.record(z.string(), text).optional(),
  })
)
const contract = {
  billing_mode: z.string().optional(),
  billing_expr: z.string().optional(),
  billing_usage_schema: usage
    .nullish()
    .transform((schema) => schema ?? undefined),
}
const catalogSchema = z.object({
  success: z.literal(true),
  viewer_id: z.number().int().positive(),
  group_ratio: z.record(z.string(), amount),
  data: z.array(
    z.object({
      ...contract,
      id: z.number().default(0),
      model_name: z.string().min(1),
      quota_type: z.union([z.literal(0), z.literal(1)]),
      model_ratio: amount,
      completion_ratio: amount,
      model_price: amount.optional(),
      cache_ratio: amount.nullish(),
      create_cache_ratio: amount.nullish(),
      image_ratio: amount.nullish(),
      audio_ratio: amount.nullish(),
      audio_completion_ratio: amount.nullish(),
      enable_groups: z.array(z.string()),
      image_price_expr: z.string().optional(),
      ordinary_pricing: z.boolean().optional(),
      ordinary_pricing_groups: z.array(z.string()).optional(),
      price_unavailable: z.boolean().optional(),
      billing_plugin_variants: z
        .array(
          z.object({
            plugin_key: z.string(),
            enable_groups: z.array(z.string()).optional(),
            plugin_name: z.string(),
            billing_expr: z.string(),
            billing_mode: z.enum(['ratio', 'tiered_expr']).optional(),
            billing_usage_schema: usage
              .nullish()
              .transform((schema) => schema ?? {}),
          })
        )
        .optional(),
    })
  ),
})
export type PriceVisit = { changes: PriceChanges; record: PriceRecord }

export async function checkPriceChanges(
  userId: number
): Promise<PriceVisit | null> {
  const previous = readPriceRecord(userId)
  const recordedAt = Date.now()
  const result = await api.get('/api/pricing', {
    params: { view: 'changes' },
    headers: previous?.tag ? { 'If-None-Match': previous.tag } : undefined,
    validateStatus: (status) => status === 200 || status === 304,
    timeout: 15000,
    skipErrorHandler: true,
  })
  if (result.status === 304) return null
  const catalog = catalogSchema.parse(requireServerSuccess(result.data))
  if (catalog.viewer_id !== userId) return null
  const { comparePrices } = await import('./price-notice')
  const { snapshot, changes } = await comparePrices(catalog, previous?.snapshot)
  const tag = result.headers?.etag
  return {
    changes,
    record: {
      snapshot,
      recordedAt,
      tag: typeof tag === 'string' ? tag : undefined,
    },
  }
}
