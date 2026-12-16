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
import { ArrowRightLeft, Clock3, History, WalletCards } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { Dialog } from '@/components/dialog'
import { Button } from '@/components/ui/button'
import { TitledCard } from '@/components/ui/titled-card'
import { refreshBalance } from '@/features/wallet/lib/refresh-balance'
import { getServerErrorMessage } from '@/lib/server-error-message'

import {
  requestActivityTransfer,
  type ActivityCenter,
  type ActivityCredit,
} from '../api'
import { formatActivityQuota } from '../rewards'
import { ActivityRewardTable } from './activity-reward-table'

export function ActivityCreditCard(props: {
  userId: number
  account: ActivityCredit
}) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const [history, setHistory] = useState(false)
  const [confirmation, setConfirmation] = useState<ActivityCredit | null>(null)
  const available = props.account.wheel_quota + props.account.cashback_quota
  const waiting = props.account.pending_quota > 0
  const key = ['activity-center', props.userId]
  const wasWaiting = useRef(waiting)
  useEffect(() => {
    if (wasWaiting.current && !waiting) {
      void refreshBalance(props.userId).catch(() => undefined)
    }
    wasWaiting.current = waiting
  }, [waiting, props.userId])
  const request = useMutation({
    mutationFn: requestActivityTransfer,
    retry: false,
    meta: { errorToast: false },
    onSuccess: (record, revision) => {
      setConfirmation(null)
      client.setQueryData<ActivityCenter>(key, (old) => {
        if (!old?.rewards || old.rewards.revision !== revision) return old
        return {
          ...old,
          rewards: {
            wheel_quota: 0,
            cashback_quota: 0,
            pending_quota: record.wheel_quota + record.cashback_quota,
            revision: revision + 1,
          },
        }
      })
      toast.success(t('Transfer submitted for approval.'))
    },
    onSettled: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: key }),
        client.invalidateQueries({
          queryKey: ['activity-rewards', 'history', props.userId],
        }),
      ])
    },
  })
  const changed =
    !!confirmation && props.account.revision !== confirmation.revision
  return (
    <>
      <TitledCard
        icon={<WalletCards aria-hidden='true' />}
        title={<h2>{t('Activity credit')}</h2>}
        action={
          <Button
            size='sm'
            variant='outline'
            onClick={() => {
              setHistory(true)
              void client.invalidateQueries({ queryKey: key })
            }}
          >
            <History aria-hidden='true' />
            {t('Credit history')}
          </Button>
        }
        inlineAction
        disableHoverEffect
      >
        <div className='flex flex-col gap-4 lg:flex-row lg:items-center'>
          <dl className='grid min-w-0 flex-1 grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4'>
            <div>
              <dt className='text-muted-foreground text-xs'>
                {t('Available to transfer')}
              </dt>
              <dd className='text-primary mt-1 text-xl font-bold break-all tabular-nums'>
                {formatActivityQuota(available)}
              </dd>
            </div>
            <div>
              <dt className='text-muted-foreground text-xs'>
                {t('Wheel winnings')}
              </dt>
              <dd className='mt-1 text-lg font-semibold break-all tabular-nums'>
                {formatActivityQuota(props.account.wheel_quota)}
              </dd>
            </div>
            <div>
              <dt className='text-muted-foreground text-xs'>
                {t('Usage cashback')}
              </dt>
              <dd className='mt-1 text-lg font-semibold break-all tabular-nums'>
                {formatActivityQuota(props.account.cashback_quota)}
              </dd>
            </div>
            <div>
              <dt className='text-muted-foreground text-xs'>
                {t('Pending approval')}
              </dt>
              <dd className='mt-1 text-lg font-semibold break-all tabular-nums'>
                {formatActivityQuota(props.account.pending_quota)}
              </dd>
            </div>
          </dl>
          <Button
            disabled={available <= 0 || waiting || request.isPending}
            onClick={() => {
              request.reset()
              setConfirmation(props.account)
            }}
          >
            {waiting ? (
              <Clock3 aria-hidden='true' />
            ) : (
              <ArrowRightLeft aria-hidden='true' />
            )}
            {waiting ? t('Awaiting approval') : t('Request transfer')}
          </Button>
        </div>
        <p className='text-muted-foreground mt-3 text-xs leading-relaxed'>
          {waiting
            ? t(
                'New rewards remain available for your next transfer. You can apply again after review.'
              )
            : t(
                'Wheel winnings and cashback become spendable after approval. Invitation rewards are handled separately.'
              )}
        </p>
      </TitledCard>
      <ConfirmDialog
        open={!!confirmation}
        onOpenChange={(open) => {
          if (!open && !request.isPending) setConfirmation(null)
        }}
        title={t('Transfer all available activity credit?')}
        desc={t(
          'Submit {{amount}} for review. Only an administrator’s approval adds it to your wallet.',
          {
            amount: formatActivityQuota(
              confirmation
                ? confirmation.wheel_quota + confirmation.cashback_quota
                : 0
            ),
          }
        )}
        confirmText={t('Submit for approval')}
        isLoading={request.isPending}
        disabled={changed}
        handleConfirm={() => {
          if (confirmation && !changed) request.mutate(confirmation.revision)
        }}
      >
        {confirmation && (
          <p className='text-sm'>
            {t('Wheel winnings')}{' '}
            {formatActivityQuota(confirmation.wheel_quota)} ·{' '}
            {t('Usage cashback')}{' '}
            {formatActivityQuota(confirmation.cashback_quota)}
          </p>
        )}
        {(changed || request.isError) && (
          <p role='alert' className='text-destructive text-sm'>
            {changed
              ? t('Your activity credit changed. Refresh and try again.')
              : getServerErrorMessage(request.error)}
          </p>
        )}
      </ConfirmDialog>
      <Dialog
        open={history}
        onOpenChange={setHistory}
        title={t('Activity credit history')}
        contentClassName='sm:max-w-5xl'
      >
        {history && <ActivityRewardTable />}
      </Dialog>
    </>
  )
}
