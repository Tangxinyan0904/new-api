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
import { CircleDot, RotateCw, Ticket } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { ErrorState } from '@/components/error-state'
import { SectionPageLayout } from '@/components/layout'
import { LoadingState } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { formatPricingAmount } from '@/features/model-pricing/currency'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { getServerErrorMessage } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import { drawCounts } from './api'
import { PrizeWheel } from './components/prize-wheel'
import { WheelResults } from './components/wheel-results'
import { useWheelActivity } from './use-wheel-activity'

export function Activities() {
  const { t } = useTranslation()
  const userId = useAuthStore((s) => s.auth.user?.id)
  return (
    <SectionPageLayout>
      <SectionPageLayout.Title>{t('Activity Center')}</SectionPageLayout.Title>
      <SectionPageLayout.Content>
        {userId != null && <WheelActivity key={userId} userId={userId} />}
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
    <div className='mx-auto max-w-5xl space-y-5 pb-6'>
      <section className='bg-card grid overflow-hidden rounded-2xl border shadow-sm md:grid-cols-[.98fr_1fr]'>
        <div className='relative isolate flex items-center justify-center overflow-hidden bg-[#193540] px-8 py-10 sm:px-12 md:py-12'>
          <div
            aria-hidden='true'
            className='pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_40%_35%,#3b666b_0%,transparent_62%)]'
          />
          <div
            aria-hidden='true'
            className='pointer-events-none absolute size-[34rem] rounded-full border border-[#dae9d8]/10 outline outline-offset-[32px] outline-[#dae9d8]/10'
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
              className='size-24 text-[#e9d6a3]/75'
              strokeWidth={1}
            />
          )}
        </div>
        <div className='flex flex-col justify-center gap-5 p-5 sm:p-8'>
          <h2 className='text-2xl font-semibold tracking-tight'>
            {t('Prize wheel')}
          </h2>
          <div className='space-y-1'>
            <div className='text-muted-foreground flex items-center gap-2 text-sm'>
              <Ticket className='size-4' aria-hidden='true' />
              {t('Available spins')}
            </div>
            <div className='text-4xl font-semibold tabular-nums'>
              {formatNumber(spins, locale)}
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
              <div className='flex flex-wrap gap-2' aria-busy={drawing}>
                {drawCounts.map((count) => (
                  <Button
                    key={count}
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
      </section>
      <WheelResults
        pool={pool}
        result={result}
        history={history}
        playable={playable}
      />
    </div>
  )
}
