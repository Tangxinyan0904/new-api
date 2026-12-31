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
import { Link } from '@tanstack/react-router'
import { ArrowLeft, CircleDot, Gift, RotateCw, Ticket } from 'lucide-react'
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'

import { ErrorState } from '@/components/error-state'
import { SectionPageLayout } from '@/components/layout'
import { LoadingState } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { IconBadge } from '@/components/ui/icon-badge'
import { Progress } from '@/components/ui/progress'
import { TitledCard } from '@/components/ui/titled-card'
import { formatPricingAmount } from '@/features/model-pricing/currency'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { getServerErrorMessage } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import { drawCounts, getActivityCenter, type ActivityName } from './api'
import { ActivityCards } from './components/activity-cards'
import { ActivityCreditCard } from './components/activity-credit-card'
import { CashbackActivity } from './components/cashback-activity'
import { InvitationActivity } from './components/invitation-activity'
import { PrizeWheel } from './components/prize-wheel'
import { WheelResults } from './components/wheel-results'
import { daySeconds } from './schedule'
import { useWheelActivity } from './use-wheel-activity'

export function Activities({ event }: { event?: ActivityName } = {}) {
  const { t } = useTranslation()
  const userId = useAuthStore((s) => s.auth.user?.id)
  const client = useQueryClient()
  const directory = useQuery({
    queryKey: ['activity-center', userId],
    queryFn: ({ signal }) => getActivityCenter(signal),
    enabled: userId != null,
    staleTime: 0,
    refetchOnWindowFocus: 'always',
  })
  const center = directory.data
  const updatedAt = directory.dataUpdatedAt
  // Wake only for the next schedule transition or Beijing midnight. Server
  // timestamps keep the displayed day independent of the device clock.
  useEffect(() => {
    if (!center) return
    const midnight =
      center.now + daySeconds - ((center.now + 8 * 3600) % daySeconds)
    const boundaries = [center.wheel, center.cashback, center.invite].flatMap(
      ({ starts_at, ends_at }) => [starts_at, ends_at]
    )
    const next = Math.min(
      midnight,
      ...boundaries.filter((time) => time > center.now)
    )
    const delay =
      (next - center.now) * 1000 - Math.max(0, Date.now() - updatedAt)
    const timer = window.setTimeout(
      () => {
        for (const key of [
          'activity-center',
          'activity-wheel',
          'activity-cashback',
        ]) {
          void client.invalidateQueries({ queryKey: [key, userId] })
        }
      },
      Math.max(0, delay)
    )
    return () => window.clearTimeout(timer)
  }, [center, client, userId, updatedAt])

  const titles = {
    wheel: t('Prize wheel'),
    cashback: t('Usage cashback'),
    invite: t('Invite & earn'),
  }
  const detailWidth =
    event === 'invite' ? 'invitation-page max-w-[71rem]' : 'max-w-5xl'
  const Detail =
    event &&
    {
      wheel: WheelActivity,
      cashback: CashbackActivity,
      invite: null,
    }[event]
  return (
    <SectionPageLayout>
      <SectionPageLayout.Title>
        {event ? titles[event] : t('Activity Center')}
      </SectionPageLayout.Title>
      <SectionPageLayout.Actions>
        {event && (
          <Button
            variant='outline'
            size='sm'
            role='link'
            render={<Link to='/activities' />}
          >
            <ArrowLeft aria-hidden='true' />
            {t('All activities')}
          </Button>
        )}
      </SectionPageLayout.Actions>
      <SectionPageLayout.Content>
        {directory.isLoading && <LoadingState />}
        {directory.isError && !center && (
          <ErrorState
            description={getServerErrorMessage(directory.error)}
            onRetry={() => void directory.refetch()}
          />
        )}
        {center && userId != null && (
          <div
            className={`mx-auto space-y-5 pb-6 ${event ? detailWidth : 'max-w-7xl'}`}
          >
            {event !== 'invite' && center.rewards && (
              <ActivityCreditCard
                key={userId}
                userId={userId}
                account={center.rewards}
              />
            )}
            {event === 'invite' && (
              <InvitationActivity
                key={userId}
                userId={userId}
                invite={center.invite}
                slogan={center.notices?.invite_slogan}
                now={center.now}
              />
            )}
            <ActivityCards center={center} event={event} />
            {Detail && <Detail key={userId} userId={userId} />}
          </div>
        )}
      </SectionPageLayout.Content>
    </SectionPageLayout>
  )
}

export function WheelActivity({ userId }: { userId: number }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const {
    wheel,
    pool,
    retry,
    result,
    submit,
    rotation,
    reduceMotion,
    drawing,
    drawError,
  } = useWheelActivity(userId)
  if (wheel.isLoading) return <LoadingState />
  if (!wheel.data) {
    return (
      <ErrorState
        description={getServerErrorMessage(wheel.error)}
        onRetry={() => void wheel.refetch()}
      />
    )
  }
  const {
    enabled,
    spins,
    progress_usd: progress,
    threshold_usd: threshold,
    history,
  } = wheel.data
  const playable = enabled && pool.length > 0
  return (
    <div className='mx-auto max-w-5xl space-y-5 pb-6 dark:[--wheel-tint:36%]'>
      <TitledCard
        title={<h2>{t('Prize wheel')}</h2>}
        icon={<Gift aria-hidden='true' />}
        disableHoverEffect
        contentClassName='grid p-0 sm:p-0 md:grid-cols-[1.1fr_1fr]'
      >
        <div className='relative isolate grid min-w-0 place-items-center overflow-hidden bg-linear-to-br from-[#fff2f7] via-[#f8f6ff] to-[#edf7ff] px-6 py-5 md:px-9 md:py-8 dark:from-[#2e2432] dark:via-[#222333] dark:to-[#1b2e40]'>
          <div
            aria-hidden='true'
            className='pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(#b9acc8_1px,transparent_1px)] bg-size-[16px_16px] opacity-30 dark:opacity-15'
          />
          {playable ? (
            <PrizeWheel
              sectors={pool}
              rotation={rotation}
              reducedMotion={reduceMotion}
            />
          ) : (
            <CircleDot
              aria-hidden='true'
              className='text-muted-foreground/45 my-8 size-20'
              strokeWidth={1}
            />
          )}
        </div>
        <div className='flex min-w-0 flex-col justify-center gap-5 border-t-2 border-dashed border-[#ffd1dc] p-5 sm:p-7 md:border-s-2 md:border-t-0 dark:border-[#3b2d35]'>
          <div className='flex items-center gap-3'>
            <IconBadge tone='info' size='title'>
              <Ticket aria-hidden='true' />
            </IconBadge>
            <div className='min-w-0'>
              <div className='text-muted-foreground text-sm font-medium'>
                {t('Available spins')}
              </div>
              <div className='text-3xl leading-tight font-bold tracking-tight break-all tabular-nums sm:text-4xl'>
                {formatNumber(spins, locale)}
              </div>
            </div>
          </div>
          <div className='space-y-2'>
            <div className='flex flex-wrap justify-between gap-1 text-sm'>
              <span className='font-medium'>{t('Online top-up progress')}</span>
              <span className='text-muted-foreground tabular-nums'>
                {formatPricingAmount(progress)} /{' '}
                {formatPricingAmount(threshold)}
              </span>
            </div>
            <Progress
              className='[&_[data-slot=progress-indicator]]:rounded-full [&_[data-slot=progress-indicator]]:bg-sky-500 [&_[data-slot=progress-track]]:h-2 [&_[data-slot=progress-track]]:bg-sky-100 dark:[&_[data-slot=progress-track]]:bg-sky-950'
              aria-label={t('Online top-up progress')}
              value={Math.min(progress, threshold)}
              max={threshold}
            />
            {playable && (
              <p className='text-muted-foreground text-xs'>
                {t('Top up {{remaining}} more to earn one spin.', {
                  remaining: formatPricingAmount(
                    Math.max(0, threshold - progress)
                  ),
                })}
              </p>
            )}
          </div>
          {!playable && (
            <p className='text-muted-foreground text-sm'>
              {t('The prize wheel is currently unavailable.')}
            </p>
          )}
          {retry && !drawing ? (
            <div className='space-y-2'>
              <p className='text-sm' role='status'>
                {t(
                  'Your draw may have completed. Retry to retrieve the result.'
                )}
              </p>
              <Button onClick={() => submit(retry.count)}>
                <RotateCw aria-hidden='true' />
                {t('Retry draw ×{{count}}', { count: retry.count })}
              </Button>
            </div>
          ) : (
            playable && (
              <div className='grid grid-cols-3 gap-2' aria-busy={drawing}>
                {drawCounts.map((count) => (
                  <Button
                    key={count}
                    className='min-w-0 px-1 text-xs sm:text-sm'
                    variant={count === 1 ? 'default' : 'outline'}
                    disabled={drawing || spins < count}
                    onClick={() => submit(count)}
                  >
                    {t('Draw ×{{count}}', { count })}
                  </Button>
                ))}
              </div>
            )
          )}
          {drawError && (
            <p className='text-destructive text-sm' role='alert'>
              {getServerErrorMessage(drawError)}
            </p>
          )}
        </div>
      </TitledCard>
      <WheelResults
        pool={pool}
        result={result}
        history={history}
        playable={playable}
      />
    </div>
  )
}
