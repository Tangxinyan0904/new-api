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
import { formatQuotaWithCurrency } from '@/lib/currency'
import { parseQuotaFromDollars } from '@/lib/format'

import type { CashbackDay } from './api'
import { daySeconds } from './schedule'

export function validActivityCap(value: string) {
  const quota = parseQuotaFromDollars(Number(value))
  return (
    value.trim() !== '' &&
    Number.isSafeInteger(quota) &&
    (Number(value) === 0 || quota > 0)
  )
}

export function hasAtMostTwoDecimals(value: number) {
  return Math.abs(Math.round(value * 100) - value * 100) < 1e-6
}

export function formatActivityQuota(quota: number) {
  return formatQuotaWithCurrency(quota, {
    digitsLarge: 6,
    digitsSmall: 6,
    abbreviate: false,
  })
}

export function cashbackStatus(day: CashbackDay, today: number) {
  if (day.claimed_at) return 'claimed'
  if (day.day_start === today) return 'pending'
  if (!day.reward_quota) return 'empty'
  if (day.day_start === today - daySeconds) return 'available'
  return 'expired'
}
