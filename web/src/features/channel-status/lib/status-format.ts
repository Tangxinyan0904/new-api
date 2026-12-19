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
import dayjs from 'dayjs'
import type { TFunction } from 'i18next'

import { formatNumber } from '@/lib/format'

import type { ChannelModelStatus } from '../types'

export function formatStatusTimeRange(start: number, seconds: number): string {
  return `${dayjs.unix(start).format('HH:mm')}–${dayjs.unix(start + seconds).format('HH:mm')}`
}

/** Show a missing measurement separately from a compensated zero. */
export function formatFirstTokenTime(ms?: number | null): string {
  if (ms == null) return '—'
  if (ms > 0 && ms < 100) return `${formatNumber(ms)}ms`
  return `${formatNumber(ms / 1000)}s`
}

/** Show the raw token totals behind a displayed cache rate, including when capped. */
export function formatCacheTokenSummary(
  t: TFunction,
  usage: Pick<ChannelModelStatus, 'cache_read_tokens' | 'cache_input_tokens'>,
  locale?: string
): string {
  if (usage.cache_input_tokens === 0) {
    return t('No eligible requests to display.')
  }
  return t('{{cached}} of {{total}} input tokens served from cache.', {
    cached: formatNumber(usage.cache_read_tokens, locale),
    total: formatNumber(usage.cache_input_tokens, locale),
  })
}
