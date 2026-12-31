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
import { useState } from 'react'

import { ErrorState } from '@/components/error-state'
import { AffiliateRewardsCard } from '@/features/wallet/components/affiliate-rewards-card'
import { TransferDialog } from '@/features/wallet/components/dialogs/transfer-dialog'
import { TransferHistoryDialog } from '@/features/wallet/components/dialogs/transfer-history-dialog'
import { useAffiliate } from '@/features/wallet/hooks/use-affiliate'

import { getWeeklyReport, type ActivityCenter } from '../api'
import { activityDateTime } from '../schedule'
import { WeeklyShareCard } from './weekly-share-card'

export function InvitationActivity({
  userId,
  invite,
  slogan,
  now,
}: {
  userId: number
  invite: ActivityCenter['invite']
  slogan?: string
  now: number
}) {
  const weekly = useQuery({
    // The parent refreshes its server clock at Beijing midnight.
    queryKey: ['activity-weekly', userId, activityDateTime(now).slice(0, 10)],
    queryFn: ({ signal }) => getWeeklyReport(signal),
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    retry: false,
  })
  const [transferOpen, setTransferOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const {
    affiliateLink,
    loading,
    refreshing,
    rebateSummary,
    refetch,
    transferQuota,
    transferring,
  } = useAffiliate()

  if (!loading && (!rebateSummary || !affiliateLink)) {
    return <ErrorState onRetry={() => void refetch()} />
  }
  return (
    <>
      <WeeklyShareCard
        link={affiliateLink}
        report={weekly.data}
        failed={weekly.isError}
        invite={invite}
        slogan={slogan}
        now={now}
        retry={() => void weekly.refetch()}
      />
      <AffiliateRewardsCard
        rebateSummary={rebateSummary}
        minimumTransferQuota={rebateSummary?.min_transfer_quota ?? 0}
        onRefresh={() => {
          void refetch()
          void weekly.refetch()
        }}
        onTransfer={() => setTransferOpen(true)}
        onOpenTransferHistory={() => setHistoryOpen(true)}
        complianceConfirmed={
          rebateSummary?.payment_compliance_confirmed !== false
        }
        loading={loading}
        refreshing={refreshing || weekly.isFetching}
        transferring={transferring}
      />
      <TransferDialog
        open={transferOpen}
        onOpenChange={setTransferOpen}
        onConfirm={transferQuota}
        availableQuota={rebateSummary?.total_pending_quota ?? 0}
        requireApproval={rebateSummary?.require_approval ?? true}
        transferring={transferring}
      />
      <TransferHistoryDialog open={historyOpen} onOpenChange={setHistoryOpen} />
    </>
  )
}
