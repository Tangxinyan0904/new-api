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
import { useQuery } from '@tanstack/react-query'

import { hasPermission } from '@/lib/admin-permissions'
import { ROLE } from '@/lib/roles'
import { useAuthStore } from '@/stores/auth-store'

import {
  channelCostQueryKeys,
  getChannelCostStats,
  getLowUpstreamBalanceCount,
} from '../api'
import type { CostSnapshot } from '../types'

const interval = 5 * 60_000

function useCostViewer() {
  const user = useAuthStore((state) => state.auth.user)
  if (
    user &&
    user.role >= ROLE.ADMIN &&
    hasPermission(user, 'channel_cost', 'read')
  ) {
    return user.id
  }
}

// All reads are local. Allow the scheduler time to publish a new result,
// including after an edit or when the first seven days are being rolled up.
export function useCostDashboard(pending?: PendingCollection) {
  const viewer = useCostViewer()
  return useQuery({
    queryKey: channelCostQueryKeys.stats(viewer),
    queryFn: getChannelCostStats,
    enabled: viewer !== undefined,
    refetchInterval: (query) => {
      const snapshot = query.state.data?.snapshot
      if (query.state.error) return 60_000
      if (!snapshot || awaitingCollection(snapshot, pending)) return 10_000
      const next = snapshot.next_at * 1000 - Date.now()
      if (next < -interval) return 60_000
      return Math.min(interval, Math.max(20_000, next + 15_000))
    },
    retry: false,
    meta: { errorToast: false },
  })
}

export interface PendingCollection {
  previousFinish: number
  requestedAt: number
}

export function awaitingCollection(
  snapshot: CostSnapshot,
  pending?: PendingCollection
) {
  // Compare server times to each other. The browser can be ahead of the
  // server and its millisecond clock has finer precision than a report.
  return (
    !!pending &&
    snapshot.finished_at === pending.previousFinish &&
    Date.now() - pending.requestedAt < interval
  )
}

/** The shared sidebar only needs the saved count, never the full report. */
export function useLowUpstreamBalanceCount(): number {
  const viewer = useCostViewer()
  const query = useQuery({
    queryKey: channelCostQueryKeys.low(viewer),
    queryFn: getLowUpstreamBalanceCount,
    enabled: viewer !== undefined,
    refetchInterval: interval,
    retry: false,
    meta: { errorToast: false },
  })
  return viewer === undefined ? 0 : (query.data ?? 0)
}
