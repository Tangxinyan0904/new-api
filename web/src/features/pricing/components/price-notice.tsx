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
import { lazy, Suspense, useEffect, useState } from 'react'

import { useStatus } from '@/hooks/use-status'
import { getModuleAccessFromStatus } from '@/lib/nav-modules'
import {
  priceRecordKey,
  readPriceRecord,
  savePriceRecord,
} from '@/stores/price-notice-store'

import { checkPriceChanges, type PriceVisit } from '../lib/price-notice-request'

const PriceNoticeDialog = lazy(() => import('./price-notice-dialog'))

export default function PriceNotice(props: { userId: number }) {
  const { status } = useStatus()
  const userId = props.userId
  const enabled =
    !!status && getModuleAccessFromStatus(status, 'pricing').enabled
  const [dismissed, setDismissed] = useState<PriceVisit | null>(null)
  const { data: visit, refetch } = useQuery({
    queryKey: ['price-notice', userId],
    queryFn: () => checkPriceChanges(userId),
    enabled,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
    meta: { errorToast: false, redirectOnServerError: false },
  })
  const show =
    !!visit &&
    (visit.changes.groups.length > 0 || visit.changes.models.length > 0)
  useEffect(() => {
    if (!enabled) return
    function onReturn(event: PageTransitionEvent) {
      if (event.persisted) void refetch()
    }
    window.addEventListener('pageshow', onReturn)
    return () => window.removeEventListener('pageshow', onReturn)
  }, [enabled, refetch])

  useEffect(() => {
    if (!visit || !enabled) return
    if (!show) {
      savePriceRecord(userId, visit.record)
      return
    }
    // A different tab may have accepted the new prices during this request.
    const sync = (event?: StorageEvent) => {
      if (event && event.key !== priceRecordKey(userId)) return
      const saved = readPriceRecord(userId)
      if (
        saved &&
        (saved.recordedAt > visit.record.recordedAt ||
          (saved.tag && saved.tag === visit.record.tag))
      ) {
        setDismissed(visit)
      }
    }
    sync()
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [enabled, userId, visit, show])

  if (!enabled || !show || !visit || dismissed === visit) return null
  return (
    <Suspense fallback={null}>
      <PriceNoticeDialog
        changes={visit.changes}
        onDismiss={() => {
          savePriceRecord(userId, visit.record)
          setDismissed(visit)
        }}
      />
    </Suspense>
  )
}
