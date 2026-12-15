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
import { useState } from 'react'

import { ErrorState } from '@/components/error-state'
import { AffiliateRewardsCard } from '@/features/wallet/components/affiliate-rewards-card'
import { TransferDialog } from '@/features/wallet/components/dialogs/transfer-dialog'
import { TransferHistoryDialog } from '@/features/wallet/components/dialogs/transfer-history-dialog'
import { useAffiliate } from '@/features/wallet/hooks/use-affiliate'

export function InvitationActivity() {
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

  if (!loading && !rebateSummary) {
    return <ErrorState onRetry={() => void refetch()} />
  }
  return (
    <>
      <AffiliateRewardsCard
        user={null}
        affiliateLink={affiliateLink}
        rebateSummary={rebateSummary}
        minimumTransferQuota={rebateSummary?.min_transfer_quota ?? 0}
        onRefresh={refetch}
        onTransfer={() => setTransferOpen(true)}
        onOpenTransferHistory={() => setHistoryOpen(true)}
        complianceConfirmed={
          rebateSummary?.payment_compliance_confirmed !== false
        }
        loading={loading}
        refreshing={refreshing}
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
