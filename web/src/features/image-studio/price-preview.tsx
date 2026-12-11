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
import { useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { LoadingState } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { ModelPriceCell } from '@/features/pricing/components/model-price-cell'
import { useBillingTime } from '@/features/pricing/hooks/use-billing-time'
import { toIntlLocale } from '@/i18n/languages'
import { formatBillingCurrencyFromUSD } from '@/lib/currency'
import { formatNumber } from '@/lib/format'
import { useAuthStore } from '@/stores/auth-store'
import {
  DEFAULT_CURRENCY_CONFIG,
  useSystemConfigStore,
} from '@/stores/system-config-store'

import { getImageStudioPricing } from './api'
import { getImageStudioQuote } from './price'

export function StudioPricePreview(props: {
  group: string
  model: string
  values: Record<string, string>
  prompt: string
  referenceOnly: boolean
}) {
  const { t, i18n } = useTranslation()
  const user = useAuthStore((s) => s.auth.user)
  const pricing = useQuery({
    queryKey: [
      'image-studio',
      'pricing',
      user?.id,
      user?.group,
      props.group,
      props.model,
    ],
    queryFn: () => getImageStudioPricing(props.group, props.model),
    staleTime: 60_000,
    retry: false,
    meta: { errorToast: false, redirectOnServerError: false },
  })
  const billingTime = useBillingTime(pricing.data?.model.billing_expr)
  // The shared currency formatter reads the live site configuration.
  const currency = useSystemConfigStore((s) => s.config.currency)
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const priceFormat = {
    digitsLarge: 6,
    digitsSmall: 8,
    abbreviate: false,
    locale,
  }
  let detail: ReactNode
  let charge = t('Estimate unavailable')
  if (pricing.isPending) {
    detail = <LoadingState inline size='sm' message={t('Loading...')} />
    charge = ''
  } else if (pricing.isError) {
    detail = (
      <Button
        type='button'
        variant='link'
        size='sm'
        className='h-auto p-0'
        disabled={pricing.isFetching}
        onClick={() => void pricing.refetch()}
      >
        {t('Retry')}
      </Button>
    )
  } else {
    const { model, group_ratio } = pricing.data
    const quote = getImageStudioQuote(
      model,
      group_ratio,
      props.values,
      props.prompt.trim(),
      billingTime === undefined ? undefined : new Date(billingTime)
    )
    // Group rates can have more than two decimals; keep even a small discount exact.
    const ratio = Number.isFinite(group_ratio)
      ? group_ratio.toLocaleString(locale, { maximumSignificantDigits: 17 })
      : ''
    if (quote.kind === 'fixed') {
      charge = formatBillingCurrencyFromUSD(quote.totalUSD, priceFormat)
      detail =
        quote.unitUSD !== undefined && quote.imageCount !== undefined
          ? t('{{price}}/image × {{quantity}} × {{ratio}} group rate', {
              price: formatBillingCurrencyFromUSD(quote.unitUSD, priceFormat),
              quantity: formatNumber(quote.imageCount, locale),
              ratio,
            })
          : t('{{price}} × {{ratio}} group rate', {
              price: formatBillingCurrencyFromUSD(quote.baseUSD, priceFormat),
              ratio,
            })
    } else if (quote.kind === 'free') {
      charge = formatBillingCurrencyFromUSD(0, priceFormat)
      detail = t('Group ratio {{ratio}}', { ratio })
    } else if (quote.kind === 'usage') {
      charge = t('Billed on actual usage')
      const unit =
        currency.quotaPerUnit > 0
          ? currency.quotaPerUnit
          : DEFAULT_CURRENCY_CONFIG.quotaPerUnit
      detail = (
        <div className='space-y-1'>
          <span>{t('Group ratio {{ratio}}', { ratio })}</span>
          <ModelPriceCell
            model={{
              ...model,
              // Legacy ratio prices in ModelPriceCell assume 500,000 quota units per USD.
              model_ratio:
                (model.model_ratio * DEFAULT_CURRENCY_CONFIG.quotaPerUnit) /
                unit,
              enable_groups: [props.group],
              group_ratio: { [props.group]: group_ratio },
            }}
            options={{ selectedGroup: props.group }}
            showImageTokenPrices
            showExpression={false}
          />
        </div>
      )
    }
  }
  return (
    <div
      aria-live='polite'
      className='bg-muted/50 space-y-1 rounded-lg px-3 py-2.5'
    >
      <div className='flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-sm'>
        <span>
          {props.referenceOnly
            ? t('Site reference price')
            : t('Estimated charge')}
        </span>
        {charge && (
          <strong className='font-semibold tabular-nums'>{charge}</strong>
        )}
      </div>
      {detail && <div className='text-muted-foreground text-xs'>{detail}</div>}
    </div>
  )
}
