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
  CircleCheck,
  Copy,
  Download,
  Link2,
  Loader2,
  Share2,
  ShieldCheck,
  Sparkles,
} from 'lucide-react'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { CopyButton } from '@/components/copy-button'
import { ErrorState } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { TitledCard } from '@/components/ui/titled-card'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'

import type { ActivityCenter, WeeklyReport } from '../api'
import { activityStatus } from '../schedule'
import { downloadWeeklyPNG, weeklyPNG } from '../weekly-report'
import { WeeklyPoster } from './weekly-poster'

interface WeeklyShareProps {
  link: string
  report?: WeeklyReport
  failed: boolean
  retry: () => void
  invite: ActivityCenter['invite']
  slogan?: string
  now: number
}

export function WeeklyShareCard({
  link,
  report,
  failed,
  retry,
  invite,
  slogan,
  now,
}: WeeklyShareProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const poster = useRef<SVGSVGElement>(null)
  const [busy, setBusy] = useState<'copy' | 'save' | null>(null)
  const ready = Boolean(link && report)
  const rebate =
    activityStatus(invite, now) === 'active' && invite.rate_percent > 0

  async function share(action: 'copy' | 'save') {
    if (!poster.current || !report || busy) return
    if (
      action === 'copy' &&
      (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined')
    ) {
      toast.error(t('Image copying is unavailable. Save the PNG instead.'))
      return
    }
    setBusy(action)
    try {
      if (action === 'copy') {
        // Begin writing inside the user gesture even while assets are decoding.
        await navigator.clipboard.write([
          new ClipboardItem({ 'image/png': weeklyPNG(poster.current) }),
        ])
        toast.success(t('Weekly report copied'))
      } else {
        downloadWeeklyPNG(await weeklyPNG(poster.current), report.start_time)
      }
    } catch {
      toast.error(
        action === 'copy'
          ? t('Image copying is unavailable. Save the PNG instead.')
          : t('Could not save the weekly report. Please try again.')
      )
    } finally {
      setBusy(null)
    }
  }

  return (
    <TitledCard
      title={<h3>{t('Referral Program')}</h3>}
      icon={<Share2 aria-hidden='true' />}
      iconTone='chart-3'
      disableHoverEffect
      inlineAction
      headerClassName='py-3 sm:py-3.5'
      action={
        ready && (
          <span className='inline-flex max-w-40 items-center gap-1.5 rounded-full bg-emerald-500/10 px-2.5 py-1.5 text-xs leading-tight font-medium text-emerald-700 sm:max-w-none dark:text-emerald-300'>
            <CircleCheck aria-hidden='true' className='size-3.5 shrink-0' />
            {t('Invitation link included')}
          </span>
        )
      }
      contentClassName='grid min-w-0 items-center gap-5 xl:grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)] xl:gap-8'
    >
      <div className='min-w-0'>
        {report && link && (
          <WeeklyPoster
            ref={poster}
            report={report}
            link={link}
            slogan={slogan}
          />
        )}
        {!report && failed && (
          <ErrorState
            title={t('Could not load the weekly report')}
            onRetry={retry}
          />
        )}
        {!ready && !failed && (
          <Skeleton className='aspect-[20/11] w-full rounded-2xl' />
        )}
      </div>
      <div className='flex min-w-0 flex-col gap-4'>
        <div className='space-y-2'>
          <h3 className='flex items-center gap-2 text-lg font-bold'>
            <Sparkles
              className='size-5 shrink-0 text-amber-600 dark:text-amber-300'
              aria-hidden='true'
            />
            {t('Share your week and invite friends')}
          </h3>
          <p className='text-muted-foreground text-sm leading-relaxed'>
            {rebate
              ? t(
                  'Earn a {{rate}}% rebate on friends’ top-ups during this event.',
                  { rate: formatNumber(invite.rate_percent, locale) }
                )
              : t('Share your referral link to invite others to join.')}
          </p>
        </div>
        <div className='grid grid-cols-[1.15fr_1fr] gap-2.5'>
          <Button
            variant='default'
            className='h-auto min-h-10 min-w-0 px-2 py-2 text-sm whitespace-normal'
            disabled={!ready || !!busy}
            onClick={() => void share('copy')}
          >
            {busy === 'copy' ? (
              <Loader2 className='animate-spin' />
            ) : (
              <Copy data-icon='inline-start' />
            )}
            {t('Copy report image')}
          </Button>
          <Button
            variant='outline'
            className='h-auto min-h-10 min-w-0 px-2 py-2 text-sm whitespace-normal'
            disabled={!ready || !!busy}
            onClick={() => void share('save')}
          >
            {busy === 'save' ? (
              <Loader2 className='animate-spin' />
            ) : (
              <Download data-icon='inline-start' />
            )}
            {t('Save PNG')}
          </Button>
        </div>
        <div className='space-y-2.5 border-t pt-4'>
          <div className='flex flex-wrap items-center justify-between gap-2 text-sm'>
            <h4 className='flex items-center gap-2 font-semibold'>
              <Link2 aria-hidden='true' className='size-4' />
              {t('Personal referral link')}
            </h4>
            <span className='text-xs font-medium text-emerald-700 dark:text-emerald-300'>
              {t('No code needed')}
            </span>
          </div>
          {link ? (
            <div className='bg-background/60 flex min-w-0 items-center gap-2 rounded-xl border p-1.5 ps-3'>
              <code
                className='min-w-0 flex-1 text-[11px] leading-5 wrap-anywhere select-all sm:text-xs'
                dir='ltr'
              >
                {link}
              </code>
              <CopyButton
                value={link}
                variant='outline'
                size='sm'
                className='h-8 gap-1.5 px-2.5 text-xs'
                tooltip={t('Copy referral link')}
                aria-label={t('Copy referral link')}
              >
                {t('Copy link')}
              </CopyButton>
            </div>
          ) : (
            <Skeleton className='h-11 w-full' />
          )}
          <p className='text-muted-foreground text-[13px] leading-relaxed'>
            {t(
              'The browser remembers the first valid invitation link or QR code for 30 days. Friends who sign up in that browser are linked to the first inviter.'
            )}
          </p>
        </div>
        <p className='text-muted-foreground flex items-start gap-2 text-xs leading-relaxed'>
          <ShieldCheck
            aria-hidden='true'
            className='mt-0.5 size-3.5 shrink-0 text-emerald-700 dark:text-emerald-300'
          />
          {t(
            'The image excludes API keys, conversations and referral earnings.'
          )}
        </p>
      </div>
    </TitledCard>
  )
}
