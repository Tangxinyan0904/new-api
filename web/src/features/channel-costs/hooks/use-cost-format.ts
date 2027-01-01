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

import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { toIntlLocale } from '@/i18n/languages'
import { formatQuotaWithCurrency } from '@/lib/currency'
import { formatNumber } from '@/lib/format'

import type { ChannelCostRange } from '../types'

const zone = 'Asia/Shanghai'

export function useCostFormat() {
  const { i18n, t } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  return useMemo(() => {
    const date = new Intl.DateTimeFormat(locale, {
      timeZone: zone,
      dateStyle: 'long',
    })
    const short = new Intl.DateTimeFormat(locale, {
      timeZone: zone,
      month: 'numeric',
      day: 'numeric',
    })
    const time = new Intl.DateTimeFormat(locale, {
      timeZone: zone,
      hourCycle: 'h23',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    const minute = new Intl.DateTimeFormat(locale, {
      timeZone: zone,
      hourCycle: 'h23',
      hour: '2-digit',
      minute: '2-digit',
    })
    const rangeNames = {
      today: t('Today'),
      yesterday: t('Yesterday'),
      week: t('Last 7 days'),
    }
    return {
      rangeNames,
      date: (today: number, range: ChannelCostRange) =>
        range === 'week'
          ? date.formatRange((today - 6 * 86400) * 1000, today * 1000)
          : date.format((today - (range === 'yesterday' ? 86400 : 0)) * 1000),
      clock: (unix: number) => time.format(unix * 1000),
      stamp: (unix: number) =>
        `${short.format(unix * 1000)} ${minute.format(unix * 1000)}`,
      tick: (unix: number, range: ChannelCostRange) =>
        (range === 'week' ? short : minute).format(unix * 1000),
      money: (quota: number | null) =>
        quota === null
          ? '—'
          : formatQuotaWithCurrency(quota, {
              locale,
              showSymbol: true,
              abbreviate: false,
            }),
      axis: (quota: number) =>
        formatQuotaWithCurrency(quota, {
          locale,
          showSymbol: false,
          compact: true,
          abbreviate: false,
        }),
      number: (n: number) => formatNumber(n, locale),
      usd: (n: number) => `$${formatNumber(n, locale)}`,
      pct: (n: number | null) =>
        n === null ? '—' : `${formatNumber(n, locale)}%`,
      ratio: (n: number | null) => (n === null ? '—' : `${n}×`),
    }
  }, [locale, t])
}
