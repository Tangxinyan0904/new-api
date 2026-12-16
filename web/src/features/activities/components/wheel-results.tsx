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
import { CircleDot, History, Wallet } from 'lucide-react'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/empty-state'
import { TitledCard } from '@/components/ui/titled-card'
import { formatPricingAmount } from '@/features/model-pricing/currency'
import { toIntlLocale } from '@/i18n/languages'
import { formatTimestamp } from '@/lib/format'

import type { WheelDraw } from '../api'
import type { wheelSectors } from '../wheel-sectors'

export function WheelResults({
  pool,
  result,
  history,
  playable,
}: {
  pool: ReturnType<typeof wheelSectors>
  result?: WheelDraw | null
  history: WheelDraw[]
  playable: boolean
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const percent = useMemo(
    () =>
      new Intl.NumberFormat(locale, {
        style: 'percent',
        maximumSignificantDigits: 3,
      }),
    [locale]
  )
  return (
    <>
      {result && (
        <section
          aria-live='polite'
          aria-label={t('Draw result')}
          className='rounded-xl border border-emerald-600/25 bg-emerald-500/5 p-5'
        >
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <h3 className='text-base font-semibold'>{t('Draw result')}</h3>
            <span className='flex items-center gap-2 font-semibold tabular-nums'>
              <Wallet className='size-4' aria-hidden='true' />
              {formatPricingAmount(result.total_usd)}
            </span>
          </div>
          {result.total_usd > 0 && (
            <p className='text-muted-foreground mt-2 text-sm'>
              {t(
                'Rewards go to your activity credit. Request a transfer to your wallet for administrator approval.'
              )}
            </p>
          )}
          <ol className='mt-3 flex flex-wrap gap-2'>
            {Array.from(result.rewards.entries(), ([position, reward]) => (
              <li
                key={position}
                className='bg-background rounded-md border px-2.5 py-1.5 text-sm tabular-nums'
              >
                <span className='text-muted-foreground mr-1.5 text-xs'>
                  #{position + 1}
                </span>
                {formatPricingAmount(reward)}
              </li>
            ))}
          </ol>
        </section>
      )}
      <div className={playable ? 'grid gap-5 md:grid-cols-2' : undefined}>
        {playable && (
          <TitledCard
            title={t('Prize pool')}
            icon={<CircleDot aria-hidden='true' />}
            iconTone='info'
            disableHoverEffect
          >
            <ul className='space-y-2'>
              {pool.map((prize) => (
                <li
                  key={prize.start}
                  className='flex justify-between gap-3 text-sm'
                >
                  <span className='flex items-center gap-2 font-medium tabular-nums'>
                    <span
                      aria-hidden='true'
                      className='border-foreground/15 size-3 rounded-full border'
                      style={{ backgroundColor: prize.fill }}
                    />
                    {formatPricingAmount(prize.amount_usd)}
                  </span>
                  <span className='text-muted-foreground tabular-nums'>
                    {percent.format(prize.sweep / 360)}
                  </span>
                </li>
              ))}
            </ul>
          </TitledCard>
        )}
        <TitledCard
          title={t('Draw history')}
          icon={<History aria-hidden='true' />}
          disableHoverEffect
        >
          {history.length ? (
            <ul className='divide-y'>
              {history.map((entry) => (
                <li
                  key={entry.id}
                  className='flex items-center justify-between gap-3 py-2.5'
                >
                  <div>
                    <span className='text-sm font-medium'>
                      {t('Draw ×{{count}}', { count: entry.count })}
                    </span>
                    <div className='text-muted-foreground text-xs'>
                      {formatTimestamp(entry.created_at)}
                    </div>
                  </div>
                  <span className='font-medium tabular-nums'>
                    {formatPricingAmount(entry.total_usd)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState
              className='min-h-24 py-4'
              icon={History}
              title={t('No draws yet')}
            />
          )}
        </TitledCard>
      </div>
    </>
  )
}
