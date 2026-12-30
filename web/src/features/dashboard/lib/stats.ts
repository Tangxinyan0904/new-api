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
import type { ModelTokenUsage, QuotaDataItem } from '@/features/dashboard/types'
import { formatCompactNumber, formatNumber } from '@/lib/format'

/**
 * Safe division: handles NaN and Infinity cases
 */
export function safeDivide(
  value: number,
  divisor: number,
  precision: number = 3
): number {
  const result = value / divisor
  if (!Number.isFinite(result)) return 0
  const factor = Math.pow(10, precision)
  return Math.round(result * factor) / factor
}

/**
 * Calculate aggregated statistics from quota data
 */
export function calculateDashboardStats(data: QuotaDataItem[]) {
  return data.reduce(
    (acc, item) => {
      const cacheRead = item.cache_read_tokens ?? 0
      const cacheCreation = item.cache_creation_tokens ?? 0
      return {
        totalQuota: acc.totalQuota + (Number(item.quota) || 0),
        totalCount: acc.totalCount + (Number(item.count) || 0),
        totalTokens: acc.totalTokens + (Number(item.token_used) || 0),
        totalCacheReadTokens:
          acc.totalCacheReadTokens +
          (Number.isFinite(cacheRead) ? Math.max(0, cacheRead) : 0),
        totalCacheCreationTokens:
          acc.totalCacheCreationTokens +
          (Number.isFinite(cacheCreation) ? Math.max(0, cacheCreation) : 0),
      }
    },
    {
      totalQuota: 0,
      totalCount: 0,
      totalTokens: 0,
      totalCacheReadTokens: 0,
      totalCacheCreationTokens: 0,
    }
  )
}

const MAX_INLINE_STAT_CHARS = 9

/**
 * Formats a stat value, switching to the compact form when the full number
 * would not fit on one line. fullValue is meant for the tooltip.
 */
export function formatStatNumber(value: number, locale: Intl.LocalesArgument) {
  const fullValue = formatNumber(value, locale)
  const displayValue =
    fullValue.length > MAX_INLINE_STAT_CHARS
      ? formatCompactNumber(value, locale)
      : fullValue

  return {
    displayValue,
    fullValue,
  }
}

/**
 * Sums tokens and cached tokens per model, busiest model first.
 */
export function aggregateModelTokenUsage(
  data: QuotaDataItem[]
): ModelTokenUsage[] {
  const byModel = new Map<string, ModelTokenUsage>()
  for (const item of data) {
    const model = item.model_name || ''
    const usage = byModel.get(model) ?? {
      model,
      tokens: 0,
      cacheTokens: 0,
      inputTokens: 0,
    }
    usage.tokens += Number(item.token_used) || 0
    usage.cacheTokens += Number(item.cache_read_tokens) || 0
    usage.inputTokens += Number(item.input_tokens) || 0
    byModel.set(model, usage)
  }
  return [...byModel.values()].sort(
    (a, b) => b.tokens - a.tokens || a.model.localeCompare(b.model)
  )
}

/**
 * Cached share of a model's input tokens, as a percentage (0-100), counted
 * like the usage log cache hit column. null when no input was recorded.
 */
export function modelCacheHitRate<
  T extends Pick<ModelTokenUsage, 'inputTokens' | 'cacheTokens'>,
>(usage: T): number | null {
  if (usage.inputTokens <= 0) return null
  return Math.min(100, (usage.cacheTokens / usage.inputTokens) * 100)
}
