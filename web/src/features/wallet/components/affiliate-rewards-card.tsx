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
import {
  CircleDollarSign,
  Coins,
  Gift,
  History,
  Info,
  RefreshCw,
  Users,
  Wallet,
  WalletCards,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { StatusBadge } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { TitledCard } from '@/components/ui/titled-card'
import { toIntlLocale } from '@/i18n/languages'
import { formatLogQuota, formatNumber, formatQuota } from '@/lib/format'

import { getAffiliateTransferActionState } from '../lib/affiliate'
import type { AffiliateRebateSummary } from '../types'

interface AffiliateRewardsCardProps {
  rebateSummary: AffiliateRebateSummary | null
  minimumTransferQuota: number
  onRefresh: () => void | Promise<void>
  onTransfer: () => void
  onOpenTransferHistory: () => void
  complianceConfirmed?: boolean
  loading?: boolean
  refreshing?: boolean
  transferring?: boolean
}

export function AffiliateRewardsCard({
  rebateSummary,
  minimumTransferQuota,
  onRefresh,
  onTransfer,
  onOpenTransferHistory,
  complianceConfirmed = true,
  loading,
  refreshing,
  transferring,
}: AffiliateRewardsCardProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const inviteReward = rebateSummary?.invite_reward_quota ?? 0
  const rechargeRebate = rebateSummary?.recharge_rebate_quota ?? 0
  const totalPending = rebateSummary?.total_pending_quota ?? inviteReward
  const pendingRequest = Boolean(rebateSummary?.pending_request)
  const submittedToday = rebateSummary?.submitted_today ?? false
  const requireApproval = rebateSummary?.require_approval ?? true
  const dailyRequestLimit = rebateSummary?.daily_request_limit ?? 0
  const dailyLimitReached =
    submittedToday && !pendingRequest && dailyRequestLimit > 0
  const actionState = getAffiliateTransferActionState({
    totalPendingQuota: totalPending,
    minimumQuota: minimumTransferQuota,
    pendingRequest,
    submittedToday,
  })
  const transferDisabled =
    !complianceConfirmed || transferring || actionState.disabled
  const invitedUsers = rebateSummary?.invited_users ?? []
  const metrics = [
    { label: t('Invitation Reward'), value: inviteReward, icon: Gift },
    { label: t('Recharge Rebate'), value: rechargeRebate, icon: Coins },
    {
      label: t('Invited Recharge'),
      value: rebateSummary?.total_invited_recharge_quota ?? 0,
      icon: WalletCards,
    },
    {
      label: t('Pending transfer'),
      value: totalPending,
      icon: CircleDollarSign,
    },
  ]

  return (
    <TitledCard
      title={<h3>{t('Invitation earnings')}</h3>}
      icon={<Wallet aria-hidden='true' />}
      iconClassName='invitation-earnings-icon'
      iconTone='info'
      disableHoverEffect
      headerClassName='py-3 sm:py-3'
      action={
        <div className='flex flex-wrap gap-2'>
          <Button
            type='button'
            variant='outline'
            size='sm'
            onClick={() => void onRefresh()}
            disabled={loading || refreshing}
          >
            <RefreshCw
              data-icon='inline-start'
              className={refreshing ? 'animate-spin' : undefined}
            />
            {refreshing ? t('Refreshing...') : t('Refresh')}
          </Button>
          <Button
            type='button'
            variant='outline'
            size='sm'
            onClick={onOpenTransferHistory}
            disabled={loading}
          >
            <History data-icon='inline-start' />
            {t('Transfer History')}
          </Button>
          <Button
            type='button'
            size='sm'
            onClick={onTransfer}
            disabled={loading || transferDisabled}
            aria-describedby={
              actionState.showMinimum
                ? 'affiliate-transfer-minimum-message'
                : undefined
            }
          >
            {t(actionState.labelKey)}
          </Button>
        </div>
      }
      contentClassName='space-y-3.5 pt-3 sm:pt-3'
    >
      {loading ? (
        <Skeleton className='h-28 rounded-xl' />
      ) : (
        <>
          <dl className='bg-muted/35 grid grid-cols-2 overflow-hidden rounded-xl border sm:grid-cols-4'>
            {metrics.map(({ label, value, icon: Icon }) => (
              <div key={label} className='min-w-0 px-3 py-3 sm:px-5 sm:py-4'>
                <dt className='text-muted-foreground flex items-center gap-1.5 text-xs font-medium'>
                  <Icon aria-hidden='true' className='size-3.5 shrink-0' />
                  {label}
                </dt>
                <dd
                  className='data-[negative=true]:text-destructive mt-1 text-base font-bold wrap-anywhere tabular-nums sm:text-xl'
                  data-negative={value < 0}
                >
                  {value < 0 ? formatLogQuota(value) : formatQuota(value)}
                </dd>
              </div>
            ))}
          </dl>
          {dailyLimitReached ? (
            <p className='text-muted-foreground text-xs leading-4'>
              {t('Daily limit of {{count}} transfer requests reached.', {
                count: dailyRequestLimit,
              })}
            </p>
          ) : null}
          {actionState.showMinimum ? (
            <p
              id='affiliate-transfer-minimum-message'
              className='text-muted-foreground text-xs leading-4'
            >
              {t('Minimum transfer amount is {{amount}}.', {
                amount: formatQuota(minimumTransferQuota),
              })}
            </p>
          ) : null}
          {rechargeRebate < 0 && (
            <p className='text-destructive text-sm'>
              {t(
                'A refund left your rebate balance negative. Future recharge rebates will cover the difference. Your wallet is unaffected.'
              )}
            </p>
          )}

          <div className='flex flex-wrap items-center justify-between gap-3'>
            <div className='flex min-w-0 flex-wrap items-center gap-2 text-xs font-medium'>
              <Users className='size-4' aria-hidden='true' />
              {t('Invited Users')}
              <span className='bg-primary/10 rounded-full px-2 py-0.5 tabular-nums'>
                {formatNumber(rebateSummary?.invited_count ?? 0, locale)}
              </span>
              {invitedUsers.slice(0, 6).map((invited) => (
                <StatusBadge
                  key={invited.id}
                  label={invited.display_name}
                  variant='neutral'
                  copyable={false}
                />
              ))}
              {invitedUsers.length > 6 ? (
                <StatusBadge
                  label={`+${formatNumber(invitedUsers.length - 6, locale)}`}
                  variant='neutral'
                  copyable={false}
                />
              ) : null}
            </div>
            <p className='text-muted-foreground flex items-center gap-1.5 text-xs'>
              <Info className='size-3.5 shrink-0' aria-hidden='true' />
              {requireApproval
                ? t('Transfer requests require admin approval.')
                : t('Transfers are credited to your balance immediately.')}
            </p>
          </div>
          {!complianceConfirmed ? (
            <p className='text-muted-foreground text-xs'>
              {t(
                'Referral reward transfer is disabled until the administrator confirms compliance terms.'
              )}
            </p>
          ) : null}
        </>
      )}
    </TitledCard>
  )
}
