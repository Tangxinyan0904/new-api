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
import { ArrowRight, Info, TrendingDown, TrendingUp } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { Badge } from '@/components/ui/badge'
import { toIntlLocale } from '@/i18n/languages'
import { formatBillingCurrencyFromUSD } from '@/lib/currency'
import { formatNumber, formatPercent } from '@/lib/format'
import { useSystemConfigStore } from '@/stores/system-config-store'

import type { ModelPriceChange, PriceDifference } from '../lib/price-notice'
import { taskPriceLabel, taskUsageUnitLabel } from '../lib/task-price-display'

function multiplier(value: number, locale: string | undefined): string {
  // Rates such as 0.0025 must not round to a different multiplier.
  const number =
    Number(value.toFixed(2)) === value
      ? formatNumber(value, locale)
      : new Intl.NumberFormat(locale, { maximumSignificantDigits: 14 }).format(
          value
        )
  return `${number}×`
}

export function PriceDelta(props: {
  change: PriceDifference
  isGroup?: boolean
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const { before, after } = props.change
  const up = after > before
  const Icon = up ? TrendingUp : TrendingDown
  const percent = before > 0 ? (Math.abs(after - before) / before) * 100 : null
  const format = (value: number) =>
    props.isGroup
      ? multiplier(value, locale)
      : formatBillingCurrencyFromUSD(value, {
          locale,
          digitsLarge: 12,
          digitsSmall: 15,
          abbreviate: false,
        })
  return (
    <span data-direction={up ? 'up' : 'down'} className='price-notice-delta'>
      <span className='price-notice-pair min-w-0 tabular-nums'>
        <del className='text-muted-foreground wrap-anywhere'>
          <span className='sr-only'>{t('Previous price')} </span>
          {format(before)}
        </del>
        <ArrowRight
          aria-hidden
          className='text-muted-foreground size-3.5 shrink-0'
        />
        <strong className='text-[17px] leading-6 font-bold wrap-anywhere'>
          <span className='sr-only'>{t('New price')} </span>
          {format(after)}
        </strong>
      </span>
      <Badge className='price-notice-direction'>
        <Icon aria-hidden className='size-3.5' />
        {up ? t('Price increase') : t('Price decrease')}
        {percent !== null && Number.isFinite(percent) && (
          <span className='tabular-nums'>
            {percent < 0.01
              ? `<${formatPercent(0.01)}`
              : formatPercent(percent)}
          </span>
        )}
      </Badge>
    </span>
  )
}

export function ModelPriceRow(props: { change: ModelPriceChange }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  useSystemConfigStore((state) => state.config.currency)
  const item = props.change
  const units = {
    token: t('1M token'),
    count: t('unit'),
    image: t('image'),
    request: t('request'),
    credit: t('credit'),
    second: t('second'),
  }
  return (
    <li className='price-notice-model'>
      <div className='flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5'>
        <h4 className='text-[15px] font-semibold wrap-anywhere'>{item.name}</h4>
        <div className='flex min-w-0 flex-wrap items-center gap-1.5'>
          {item.groups.map((group) => (
            <Badge key={group} variant='outline' className='price-notice-group'>
              {group}
            </Badge>
          ))}
          <span className='text-muted-foreground text-xs font-medium tabular-nums'>
            {multiplier(item.ratio, locale)}
          </span>
        </div>
      </div>
      {item.prices.map((price) => {
        const unit = units[price.unit]
        const unitLabel = taskUsageUnitLabel(price.field, i18n.language, unit)
        return (
          <div className='price-notice-line' key={price.key}>
            <span className='min-w-0 text-[13px] wrap-anywhere'>
              {price.field
                ? taskPriceLabel(
                    price.field.description,
                    price.label,
                    i18n.language
                  )
                : t(price.label)}
              {price.label !== 'Per-call' && price.label !== 'Per image' && (
                <span className='text-muted-foreground text-xs'>
                  {' '}
                  / {unitLabel}
                </span>
              )}
              {(price.provider || price.tier) && (
                <span className='text-muted-foreground block text-xs'>
                  {[price.provider, price.tier].filter(Boolean).join(' · ')}
                </span>
              )}
            </span>
            <PriceDelta change={price} />
          </div>
        )
      })}
      {item.pricingChanged && (
        <div className='mt-2 flex items-start gap-1.5 text-xs leading-5 text-amber-800 dark:text-amber-200'>
          <Info aria-hidden className='mt-0.5 size-4 shrink-0' />
          {t('Billing rules changed. Check the Model Square for details.')}
        </div>
      )}
    </li>
  )
}
