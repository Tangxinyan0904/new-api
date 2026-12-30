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
import { useEffect, useMemo, useState } from 'react'

import { getStartOfDay } from '@/lib/time'

import { TODAY_RANGE } from '../constants'
import { buildDashboardRange } from '../lib/filters'
import type { DashboardFilters } from '../types'

/** Roll only the Today preset forward. A custom date remains fixed even
 * when it also starts at midnight. No periodic polling is needed. */
export function useCurrentDashboardFilters(
  filters: DashboardFilters
): DashboardFilters {
  const [rollover, setRollover] = useState<Date | null>(null)
  const current = useMemo(() => {
    if (
      filters.presetDays !== TODAY_RANGE ||
      !filters.start_timestamp ||
      !rollover ||
      getStartOfDay(rollover) <= filters.start_timestamp
    ) {
      return filters
    }
    return { ...filters, ...buildDashboardRange(TODAY_RANGE, rollover) }
  }, [filters, rollover])

  const start = current.start_timestamp
  useEffect(() => {
    if (current.presetDays !== TODAY_RANGE || !start) return
    const next = new Date(start)
    next.setHours(24, 0, 0, 0)
    const timer = window.setTimeout(
      () => setRollover(new Date()),
      next.getTime() - Date.now()
    )
    return () => window.clearTimeout(timer)
  }, [current.presetDays, start])

  return current
}
