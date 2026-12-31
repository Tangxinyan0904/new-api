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
import { Link } from '@tanstack/react-router'
import {
  ArrowRight,
  CalendarClock,
  Gift,
  HandCoins,
  Megaphone,
  Users,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { StatusBadge } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import { TitledCard } from '@/components/ui/titled-card'
import { formatPricingAmount } from '@/features/model-pricing/currency'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'

import type { ActivityCenter, ActivityName } from '../api'
import { formatActivityQuota } from '../rewards'
import { activityDateTime, activityStatus } from '../schedule'
import { ActivityRules } from './activity-rules'

export function ActivityCards({
  center,
  event,
}: {
  center: ActivityCenter
  event?: ActivityName
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const { wheel, cashback, invite } = center
  const cap = (quota: number) =>
    quota ? formatActivityQuota(quota) : t('Unlimited')
  const activities = [
    {
      id: 'wheel',
      title: t('Prize wheel'),
      icon: Gift,
      tone: undefined,
      headline: t('One spin per {{amount}}', {
        amount: formatPricingAmount(wheel.threshold_usd),
      }),
      description: t('Earn spins from online top-ups and win activity credit.'),
      limit: undefined,
    },
    {
      id: 'cashback',
      title: t('Usage cashback'),
      icon: HandCoins,
      tone: 'info',
      headline: t('{{rate}}% cashback', {
        rate: formatNumber(cashback.rate_percent, locale),
      }),
      description: t('Claim yesterday’s cashback as activity credit.'),
      limit: t('Daily cap per user {{amount}}', {
        amount: cap(cashback.daily_cap_quota),
      }),
    },
    {
      id: 'invite',
      title: t('Invite & earn'),
      icon: Users,
      tone: 'chart-3',
      headline: t('{{rate}}% top-up rebate', {
        rate: formatNumber(invite.rate_percent, locale),
      }),
      description: t('Invite friends and earn rebates when they top up.'),
      limit: t('Period {{period}} · Rebate cap per friend {{amount}}', {
        period: formatNumber(invite.period, locale),
        amount: cap(invite.invitee_cap_quota),
      }),
    },
  ] as const
  const status = {
    active: { label: t('Ongoing'), variant: 'success' },
    paused: { label: t('Paused'), variant: 'neutral' },
    upcoming: { label: t('Upcoming'), variant: 'info' },
    ended: { label: t('Ended'), variant: 'neutral' },
  } as const
  return (
    <div
      className={
        event ? undefined : 'grid gap-5 pb-6 md:grid-cols-2 xl:grid-cols-3'
      }
    >
      {activities
        .filter((a) => !event || event === a.id)
        .map(
          ({ id, title, icon: Icon, tone, headline, description, limit }) => {
            const schedule = center[id]
            const start =
              activityDateTime(schedule.starts_at).replace('T', ' ') ||
              t('When enabled')
            const end =
              activityDateTime(schedule.ends_at).replace('T', ' ') ||
              t('No end date')
            const badge = status[activityStatus(schedule, center.now)]
            const link = `/activities/${id}` as const
            if (event === 'invite') {
              return (
                <TitledCard
                  key={id}
                  title={<h3>{t('Activity notices')}</h3>}
                  icon={<Megaphone aria-hidden='true' />}
                  iconTone='warning'
                  disableHoverEffect
                  action={
                    <div className='flex flex-wrap items-center gap-x-3 gap-y-2 text-xs'>
                      <StatusBadge {...badge} copyable={false} size='md' />
                      <span className='text-muted-foreground flex flex-wrap items-center gap-1.5 tabular-nums'>
                        <CalendarClock className='size-4' aria-hidden='true' />
                        {start} – {end} · {t('Activity time (UTC+8)')}
                      </span>
                    </div>
                  }
                  headerClassName='py-3 sm:py-3'
                  contentClassName='pt-3 sm:pt-3'
                >
                  <ActivityRules
                    activity='invite'
                    notice={center.notices?.invite}
                    limit={`${headline} · ${limit}`}
                  />
                </TitledCard>
              )
            }
            return (
              <TitledCard
                key={id}
                title={<h3>{event ? headline : title}</h3>}
                icon={<Icon aria-hidden='true' />}
                iconTone={tone}
                disableHoverEffect={!!event}
                inlineAction
                action={<StatusBadge {...badge} copyable={false} size='md' />}
                contentClassName={
                  event
                    ? 'grid min-w-0 gap-4 md:grid-cols-[minmax(15rem,1fr)_minmax(0,2fr)]'
                    : 'flex flex-1 flex-col gap-5'
                }
              >
                {!event && (
                  <div className='space-y-1'>
                    <p className='text-2xl font-bold tracking-tight tabular-nums'>
                      {headline}
                    </p>
                    <p className='text-muted-foreground text-sm'>
                      {description}
                    </p>
                  </div>
                )}
                <div className={event ? 'self-start' : 'mt-auto'}>
                  <div className='bg-muted/45 space-y-2 rounded-2xl p-3 text-sm'>
                    <p className='text-muted-foreground flex items-center gap-1.5 text-xs font-medium'>
                      <CalendarClock className='size-4' aria-hidden='true' />
                      {t('Activity time (UTC+8)')}
                    </p>
                    <dl className='space-y-1.5'>
                      {[
                        [t('Start'), start],
                        [t('End'), end],
                      ].map(([label, value]) => (
                        <div
                          key={label}
                          className='flex flex-wrap items-center justify-between gap-x-2 gap-y-1'
                        >
                          <dt className='text-muted-foreground'>{label}</dt>
                          <dd className='font-medium tabular-nums'>{value}</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                </div>
                {event ? (
                  <div className='min-w-0'>
                    <h4 className='mb-1.5 text-sm font-semibold'>
                      {center.notices?.[id]?.trim()
                        ? t('Activity notices')
                        : t('Activity rules')}
                    </h4>
                    <ActivityRules
                      activity={id}
                      notice={center.notices?.[id]}
                      limit={limit}
                    />
                  </div>
                ) : (
                  <Button
                    role='link'
                    render={<Link to={link} />}
                    aria-label={`${t('View details')} · ${title}`}
                  >
                    {t('View details')}
                    <ArrowRight aria-hidden='true' />
                  </Button>
                )}
              </TitledCard>
            )
          }
        )}
    </div>
  )
}
