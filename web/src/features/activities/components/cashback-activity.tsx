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
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query'
import { Check, Coins, History, Wallet } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { StatusBadge } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import { TitledCard } from '@/components/ui/titled-card'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { getServerErrorMessage } from '@/lib/server-error-message'

import {
  claimCashback,
  getCashback,
  type CashbackState,
  type CashbackDay,
} from '../api'
import { cashbackStatus, formatActivityQuota } from '../rewards'
import { activityDateTime, daySeconds } from '../schedule'

function CashbackBreakdown({ day }: { day: CashbackDay }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  return t('Eligible usage {{usage}} · Rate {{rate}}% · Cap {{cap}}', {
    usage: formatActivityQuota(day.usage_quota),
    rate: formatNumber(day.rate_basis_points / 100, locale),
    cap: day.daily_cap_quota
      ? formatActivityQuota(day.daily_cap_quota)
      : t('Unlimited'),
  })
}

export function CashbackActivity({ userId }: { userId: number }) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const queryKey = ['activity-cashback', userId]
  const state = useQuery({
    queryKey,
    queryFn: ({ signal }) => getCashback(signal),
    staleTime: 0,
    refetchOnWindowFocus: 'always',
  })
  const claim = useMutation({
    mutationFn: claimCashback,
    retry: false,
    meta: { errorToast: false },
    onSuccess: async (receipt) => {
      await client.cancelQueries({ queryKey })
      client.setQueryData<CashbackState>(
        queryKey,
        (old) =>
          old && {
            ...old,
            history: old.history.map((row) =>
              row.day_start === receipt.day_start ? receipt : row
            ),
          }
      )
      toast.success(
        t('{{amount}} added to your activity credit.', {
          amount: formatActivityQuota(receipt.reward_quota),
        })
      )
      void client.invalidateQueries({ queryKey: ['activity-center', userId] })
      void client.invalidateQueries({
        queryKey: ['activity-rewards', 'history', userId],
      })
    },
    onSettled: () => client.invalidateQueries({ queryKey }),
  })
  if (state.isLoading) return <LoadingState />
  if (!state.data) {
    return (
      <ErrorState
        description={getServerErrorMessage(state.error)}
        onRetry={() => void state.refetch()}
      />
    )
  }
  const statuses = {
    claimed: { label: t('Claimed'), variant: 'success' },
    pending: { label: t('Accumulating'), variant: 'info' },
    empty: { label: t('No reward'), variant: 'neutral' },
    available: { label: t('Available'), variant: 'warning' },
    expired: { label: t('Expired'), variant: 'neutral' },
  } as const
  const { history, today_start: today } = state.data
  const yesterday = today - daySeconds
  const previous = history.find((row) => row.day_start === yesterday)
  const current = history.find((row) => row.day_start === today)
  const claimable = previous && cashbackStatus(previous, today) === 'available'
  return (
    <>
      <TitledCard
        title={<h3>{t('Yesterday’s cashback')}</h3>}
        icon={<Wallet aria-hidden='true' />}
        iconTone='info'
        inlineAction
        action={
          <span className='text-muted-foreground text-sm tabular-nums'>
            {activityDateTime(yesterday).slice(0, 10)}
          </span>
        }
        disableHoverEffect
      >
        <div className='flex flex-wrap items-center justify-between gap-4'>
          <div className='min-w-0 space-y-1'>
            <p className='text-3xl font-bold tracking-tight break-all tabular-nums'>
              {formatActivityQuota(previous?.reward_quota ?? 0)}
            </p>
            {previous && (
              <p className='text-muted-foreground text-sm leading-relaxed tabular-nums'>
                <CashbackBreakdown day={previous} />
              </p>
            )}
          </div>
          {claimable && (
            <Button
              onClick={() => claim.mutate(yesterday)}
              disabled={claim.isPending}
              className='max-sm:w-full'
            >
              <Coins aria-hidden='true' />
              {t('Claim cashback')}
            </Button>
          )}
          {!!previous?.claimed_at && (
            <StatusBadge
              label={t('Claimed')}
              variant='success'
              icon={Check}
              size='lg'
              copyable={false}
            />
          )}
          {!claimable && !previous?.claimed_at && (
            <p className='text-muted-foreground text-sm'>
              {t('No cashback to claim today.')}
            </p>
          )}
        </div>
        {claim.isError &&
          claim.variables === yesterday &&
          !previous?.claimed_at && (
            <p className='text-destructive mt-3 text-sm' role='alert'>
              {getServerErrorMessage(claim.error)}
            </p>
          )}
        <p className='text-muted-foreground mt-4 border-t border-dashed pt-3 text-sm tabular-nums'>
          {t(
            'Today’s eligible usage {{usage}} · Estimated cashback {{amount}}',
            {
              usage: formatActivityQuota(current?.usage_quota ?? 0),
              amount: formatActivityQuota(current?.reward_quota ?? 0),
            }
          )}
        </p>
      </TitledCard>
      <TitledCard
        title={<h3>{t('Cashback history')}</h3>}
        icon={<History aria-hidden='true' />}
        disableHoverEffect
      >
        {!history.length ? (
          <EmptyState
            icon={History}
            title={t('No eligible usage yet.')}
            className='min-h-36'
          />
        ) : (
          <ul className='divide-y'>
            {history.map((day) => {
              const status = statuses[cashbackStatus(day, today)]
              return (
                <li
                  key={day.day_start}
                  className='flex flex-wrap items-center justify-between gap-3 py-3 text-sm tabular-nums first:pt-0 last:pb-0'
                >
                  <div className='space-y-1'>
                    <p className='font-medium'>
                      {activityDateTime(day.day_start).slice(0, 10)}
                    </p>
                    <p className='text-muted-foreground text-xs'>
                      <CashbackBreakdown day={day} />
                    </p>
                  </div>
                  <div className='flex flex-wrap items-center gap-3'>
                    <span className='font-semibold'>
                      {formatActivityQuota(day.reward_quota)}
                    </span>
                    <StatusBadge {...status} copyable={false} />
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </TitledCard>
    </>
  )
}
