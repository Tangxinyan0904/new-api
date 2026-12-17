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
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { TriangleAlert } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { formatLogQuota } from '@/lib/format'
import { handleServerError } from '@/lib/handle-server-error'

import { clearStaffTicketOwnerQuota } from '../api'
import { ticketQueryKeys } from '../constants'
import type { TicketRefundPreview } from '../types'

interface TicketRefundClearQuotaProps {
  ticketId: number
  ownerName: string
  preview: TicketRefundPreview
}

export function TicketRefundWarning({
  preview,
}: {
  preview: TicketRefundPreview
}) {
  const { t } = useTranslation()
  if (preview.rebate_balance >= 0 && preview.activity_quota >= 0) return null
  return (
    <Alert
      variant='destructive'
      className='border-destructive/30 bg-destructive/5'
    >
      <TriangleAlert aria-hidden />
      <AlertTitle>{t('Do not issue a full refund')}</AlertTitle>
      <AlertDescription>
        {t(
          'The applicant has a negative balance. Check their rebate balance ({{rebate}}) and activity credit ({{activity}}) before paying.',
          {
            rebate: formatLogQuota(preview.rebate_balance),
            activity: formatLogQuota(preview.activity_quota),
          }
        )}
      </AlertDescription>
    </Alert>
  )
}

/** Lets staff set a refund ticket owner's balance to zero after refunding. */
export function TicketRefundClearQuota({
  ticketId,
  ownerName,
  preview,
}: TicketRefundClearQuotaProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  // Do not let a background refetch change an open confirmation.
  const [confirmation, setConfirmation] = useState<TicketRefundPreview | null>(
    null
  )
  const mutation = useMutation({
    mutationFn: (snapshot: TicketRefundPreview) =>
      clearStaffTicketOwnerQuota(ticketId, snapshot),
    onSuccess: async (result) => {
      if (!result.success) {
        handleServerError(result)
        if (
          result.message_key !==
            'The refund balances changed. Review the updated amounts before confirming.' &&
          result.message_key !==
            'This refund ticket has already been processed.' &&
          result.message_key !== 'The user has no balance to clear'
        ) {
          return
        }
      } else {
        toast.success(t('Balance cleared'))
      }
      setConfirmation(null)
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: ticketQueryKeys.staffRefund(ticketId),
        }),
        queryClient.invalidateQueries({ queryKey: ['rebate-approvals'] }),
        queryClient.invalidateQueries({ queryKey: ['rebate-approval-detail'] }),
      ])
    },
    onError: (error) => {
      handleServerError(error)
      setConfirmation(null)
      return queryClient.invalidateQueries({
        queryKey: ticketQueryKeys.staffRefund(ticketId),
      })
    },
  })

  const shown = confirmation ?? preview
  return (
    <>
      <Button
        variant='outline'
        size='sm'
        disabled={preview.quota <= 0 || mutation.isPending}
        onClick={() =>
          setConfirmation({
            quota: preview.quota,
            rebate_balance: preview.rebate_balance,
            activity_quota: preview.activity_quota,
            inviter_rebate_reversal: preview.inviter_rebate_reversal,
            pending_reduction: preview.pending_reduction,
            cancel_pending_transfer: preview.cancel_pending_transfer,
          })
        }
      >
        {t('Clear balance')}
      </Button>
      <ConfirmDialog
        open={confirmation !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmation(null)
        }}
        title={t('Clear the balance of {{name}}?', { name: ownerName })}
        desc={t(
          'The remaining {{quota}} will be set to 0. Send the refund first: this is recorded in the logs and cannot be undone.',
          { quota: formatLogQuota(shown.quota) }
        )}
        confirmText={t('Clear balance')}
        destructive
        isLoading={mutation.isPending}
        handleConfirm={() => {
          if (confirmation) mutation.mutate(confirmation)
        }}
      >
        <TicketRefundWarning preview={shown} />
        <div className='bg-muted/50 flex flex-col gap-1 rounded-md p-3 text-sm tabular-nums'>
          <div className='flex items-center justify-between gap-3 font-medium'>
            <span>{t('Inviter rebate to reverse')}</span>
            <strong className='wrap-anywhere'>
              {formatLogQuota(shown.inviter_rebate_reversal)}
            </strong>
          </div>
          <p className='text-muted-foreground text-xs'>
            {t("The inviter's wallet balance will not change.")}
          </p>
          {shown.pending_reduction > 0 && (
            <p className='text-xs'>
              {t(
                'Of this amount, {{amount}} will be deducted from the pending transfer.',
                { amount: formatLogQuota(shown.pending_reduction) }
              )}
              {shown.cancel_pending_transfer && (
                <> {t('The pending transfer will be cancelled.')}</>
              )}
            </p>
          )}
        </div>
      </ConfirmDialog>
    </>
  )
}
