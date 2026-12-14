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
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { hasPermission } from '@/lib/admin-permissions'
import { ROLE } from '@/lib/roles'
import { useAuthStore } from '@/stores/auth-store'

import { channelCostQueryKeys, getChannelUpstreamCosts } from '../api'
import {
  getChannelCostRangeStarts,
  type ChannelCostRangeStarts,
} from '../lib/channel-cost-math'

/** Matches the server's five-minute cache of upstream answers. */
export const CHANNEL_COST_REFETCH_MS = 5 * 60_000

export const viewerTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone

/** Switch both query keys at the viewer's next local midnight, including DST. */
export function useChannelCostRangeStarts(): ChannelCostRangeStarts {
  const [starts, setStarts] = useState(() =>
    getChannelCostRangeStarts(new Date())
  )
  useEffect(() => {
    const midnight = new Date(starts.today_start * 1000)
    midnight.setHours(24, 0, 0, 0)
    const timer = setTimeout(
      () => setStarts(getChannelCostRangeStarts(new Date())),
      midnight.getTime() - Date.now()
    )
    return () => clearTimeout(timer)
  }, [starts])
  return starts
}

/**
 * Upstream costs and balance forecasts for staff who can read cost
 * statistics. The cost page and the sidebar badge share this query.
 */
export function useUpstreamReport(
  starts: ChannelCostRangeStarts,
  enabled = true
) {
  const user = useAuthStore((state) => state.auth.user)
  const canRead =
    !!user &&
    user.role >= ROLE.ADMIN &&
    hasPermission(user, 'channel_cost', 'read')
  const queryClient = useQueryClient()
  const options = {
    queryKey: channelCostQueryKeys.upstream(starts, viewerTimezone),
    retry: false,
    meta: { errorToast: false },
  }
  const query = useQuery({
    ...options,
    queryFn: () => getChannelUpstreamCosts(starts, viewerTimezone),
    enabled: canRead && enabled,
    refetchInterval: CHANNEL_COST_REFETCH_MS,
  })
  // Register a forced refresh on the same key so a simultaneous poll from
  // the page or sidebar joins this request instead of racing it.
  const refresh = () =>
    queryClient.query({
      ...options,
      staleTime: 0,
      queryFn: () => getChannelUpstreamCosts(starts, viewerTimezone, true),
    })
  return { query, refresh }
}

/** How many upstream accounts have less than a day of balance left. */
export function useLowUpstreamBalanceCount(): number {
  const starts = useChannelCostRangeStarts()
  const { query } = useUpstreamReport(starts)
  return query.data?.accounts.filter((account) => account.low).length ?? 0
}
