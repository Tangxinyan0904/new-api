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
import { Check, X } from 'lucide-react'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { getServerErrorMessage } from '@/lib/server-error-message'

import { reviewActivityTransfer, type ActivityReward } from '../api'
import { formatActivityQuota } from '../rewards'

type Decision = 'approve' | 'reject'

export function ActivityReviewActions(props: { record: ActivityReward }) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const [decision, setDecision] = useState<Decision | null>(null)
  const [voidCredit, setVoidCredit] = useState(false)
  const [reason, setReason] = useState('')
  const controlId = useId()
  const request = props.record
  const review = useMutation({
    mutationFn: (action: Decision) =>
      reviewActivityTransfer(request.id, action, voidCredit, reason),
    retry: false,
    meta: { errorToast: false },
    onSuccess: async (record) => {
      setDecision(null)
      if (record.status === 'approved') {
        toast.success(t('Approved'))
      } else if (record.status === 'returned') {
        toast.success(t('Rejected and returned'))
      } else if (record.status === 'voided') {
        toast.success(t('Rejected and voided'))
      }
      await Promise.all([
        client.invalidateQueries({ queryKey: ['activity-rewards'] }),
        client.invalidateQueries({
          queryKey: ['activity-center', request.user_id],
        }),
      ])
    },
  })
  if (request.status !== 'pending') return null
  function open(action: Decision) {
    setReason('')
    setVoidCredit(false)
    review.reset()
    setDecision(action)
  }
  const rejecting = decision === 'reject'
  const needsReason = rejecting && voidCredit && !reason.trim()
  const details = {
    name: request.display_name || request.username || String(request.user_id),
    amount: formatActivityQuota(request.wheel_quota + request.cashback_quota),
  }
  let description = t('Credit {{amount}} to the wallet of {{name}}?', details)
  let confirm = t('Approve')
  if (rejecting) {
    description = voidCredit
      ? t(
          'Permanently void {{amount}} for {{name}}? This cannot be undone.',
          details
        )
      : t(
          'Return {{amount}} to the activity credit of {{name}}? They can apply again.',
          details
        )
    confirm = voidCredit ? t('Reject and void') : t('Reject and return')
  }
  return (
    <div className='flex flex-wrap items-center gap-2 sm:w-max sm:flex-nowrap'>
      <Button
        size='sm'
        disabled={review.isPending}
        onClick={() => open('approve')}
      >
        <Check aria-hidden='true' />
        {t('Approve')}
      </Button>
      <Button
        variant='outline'
        size='sm'
        disabled={review.isPending}
        onClick={() => open('reject')}
      >
        <X aria-hidden='true' />
        {t('Reject')}
      </Button>
      <ConfirmDialog
        open={decision !== null}
        onOpenChange={(v) => {
          if (!v && !review.isPending) setDecision(null)
        }}
        title={t('Activity transfer #{{id}}', { id: request.id })}
        desc={description}
        confirmText={confirm}
        destructive={rejecting && voidCredit}
        disabled={!!needsReason}
        isLoading={review.isPending}
        handleConfirm={() => {
          if (decision && !needsReason) review.mutate(decision)
        }}
      >
        <div className='space-y-3'>
          <p className='text-muted-foreground text-xs'>
            ID {request.user_id} · {t('Wheel winnings')}{' '}
            {formatActivityQuota(request.wheel_quota)} · {t('Usage cashback')}{' '}
            {formatActivityQuota(request.cashback_quota)}
          </p>
          {rejecting && (
            <>
              <div className='flex items-center gap-2'>
                <Checkbox
                  id={controlId}
                  disabled={review.isPending}
                  checked={voidCredit}
                  onCheckedChange={(value) => setVoidCredit(value === true)}
                />
                <Label className='text-destructive' htmlFor={controlId}>
                  {t('Void this credit instead of returning it')}
                </Label>
              </div>
              <Label htmlFor={`${controlId}-reason`}>
                {t('Rejection reason')}
                {voidCredit ? ' *' : ''}
              </Label>
              <Textarea
                id={`${controlId}-reason`}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                maxLength={255}
                required={voidCredit}
                aria-invalid={needsReason}
                aria-describedby={
                  needsReason ? `${controlId}-error` : undefined
                }
                disabled={review.isPending}
              />
              {needsReason && (
                <p
                  id={`${controlId}-error`}
                  className='text-destructive text-xs'
                  role='alert'
                >
                  {t('A reason is required to void activity credit.')}
                </p>
              )}
            </>
          )}
          {review.isError && (
            <p role='alert' className='text-destructive text-sm'>
              {getServerErrorMessage(review.error)}
            </p>
          )}
        </div>
      </ConfirmDialog>
    </div>
  )
}
