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
  ArrowUpRight,
  ChartNoAxesCombined,
  Check,
  Layers,
  Boxes,
  TrendingUp,
  TrendingDown,
} from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'

import type { PriceChanges, PriceDifference } from '../lib/price-notice'
import { ModelPriceRow, PriceDelta } from './price-notice-rows'
import { SearchBar } from './search-bar'

import '@/styles/price-notice.css'

const pageSize = 12
type Direction = 'all' | 'up' | 'down'

export default function PriceNoticeDialog(props: {
  changes: PriceChanges
  onDismiss: () => void
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [direction, setDirection] = useState<Direction>('all')
  const [search, setSearch] = useState('')
  const [limit, setLimit] = useState(pageSize)
  const query = search.trim().toLowerCase()

  const totals = useMemo(() => {
    const prices = [
      ...props.changes.groups,
      ...props.changes.models.flatMap((model) => model.prices),
    ]
    const up = prices.filter((p) => p.after > p.before).length
    const rules = props.changes.models.filter((m) => m.pricingChanged).length
    return { all: prices.length + rules, up, down: prices.length - up }
  }, [props.changes])

  const rows = useMemo(() => {
    const match = (name: string) => name.toLowerCase().includes(query)
    const include = (price: PriceDifference) => {
      if (direction === 'all') return true
      return direction === 'up'
        ? price.after > price.before
        : price.after < price.before
    }
    const groups = props.changes.groups.filter(
      (group) => match(group.name) && include(group)
    )
    const models = props.changes.models.flatMap((model) => {
      if (!match(model.name) && !model.groups.some(match)) return []
      const prices = model.prices.filter(include)
      const pricingChanged = direction === 'all' && model.pricingChanged
      return prices.length || pricingChanged
        ? [{ ...model, prices, pricingChanged }]
        : []
    })
    return { groups, models }
  }, [props.changes, direction, query])
  const visibleGroups = rows.groups.slice(0, limit)
  const visibleModels = rows.models.slice(
    0,
    Math.max(0, limit - visibleGroups.length)
  )
  const remaining = rows.groups.length + rows.models.length - limit

  return (
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open) props.onDismiss()
      }}
      title={
        <span className='flex items-center gap-2.5'>
          <span className='price-notice-icon'>
            <ChartNoAxesCombined aria-hidden className='size-5' />
          </span>
          {t('Price changes')}
        </span>
      }
      description={t(
        'Since your last visit. Model prices include your group rates.'
      )}
      contentClassName='price-notice sm:max-w-[660px]'
      headerClassName='price-notice-heading'
      titleClassName='text-xl font-bold'
      descriptionClassName='text-[13px] leading-5'
      footerClassName='price-notice-footer'
      bodyClassName='space-y-4'
      footer={
        <>
          <Button
            variant='outline'
            role='link'
            className='min-w-0 gap-1.5'
            render={<Link to='/pricing' />}
            onClick={props.onDismiss}
          >
            {t('Model Square')}
            <ArrowUpRight className='size-4' aria-hidden />
          </Button>
          <Button className='min-w-0 gap-1.5' onClick={props.onDismiss}>
            <Check aria-hidden className='size-4' />
            {t('I understand')}
          </Button>
        </>
      }
    >
      <ToggleGroup
        aria-label={t('Filter by price change')}
        spacing={2}
        className='price-notice-filters'
        value={[direction]}
        onValueChange={(values) => {
          const value = values[0]
          if (value === 'all' || value === 'up' || value === 'down') {
            setDirection(value)
            setLimit(pageSize)
          }
        }}
      >
        <ToggleGroupItem value='all'>
          {t('All')} <b>{formatNumber(totals.all, locale)}</b>
        </ToggleGroupItem>
        <ToggleGroupItem value='up' disabled={!totals.up} data-direction='up'>
          <TrendingUp aria-hidden />
          {t('Increases')} <b>{formatNumber(totals.up, locale)}</b>
        </ToggleGroupItem>
        <ToggleGroupItem
          value='down'
          disabled={!totals.down}
          data-direction='down'
        >
          <TrendingDown aria-hidden />
          {t('Decreases')} <b>{formatNumber(totals.down, locale)}</b>
        </ToggleGroupItem>
      </ToggleGroup>
      {props.changes.groups.length + props.changes.models.length > pageSize && (
        <SearchBar
          value={search}
          onChange={(value) => {
            setSearch(value)
            setLimit(pageSize)
          }}
          onClear={() => setSearch('')}
          placeholder={t('Search models or groups')}
        />
      )}
      {!!visibleGroups.length && (
        <section className='space-y-2'>
          <h3 className='price-notice-section'>
            <Layers aria-hidden />
            {t('Group rate changes')}
          </h3>
          <ul className='price-notice-groups'>
            {visibleGroups.map((group) => (
              <li key={group.name} className='price-notice-line'>
                <span className='min-w-0 font-semibold wrap-anywhere'>
                  {group.name}
                </span>
                <PriceDelta isGroup change={group} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {!!visibleModels.length && (
        <section className='space-y-2'>
          <h3 className='price-notice-section'>
            <Boxes aria-hidden />
            {t('Model price changes')}
            <span className='text-muted-foreground text-xs font-normal'>
              {t('Unchanged group rates')}
            </span>
          </h3>
          <ul className='space-y-2.5'>
            {visibleModels.map((item) => (
              <ModelPriceRow
                key={JSON.stringify([item.name, item.ratio, item.groups])}
                change={item}
              />
            ))}
          </ul>
        </section>
      )}
      {!visibleGroups.length && !visibleModels.length && (
        <p className='text-muted-foreground py-4 text-center'>
          {t('No matching results')}
        </p>
      )}
      {remaining > 0 && (
        <Button
          className='w-full'
          variant='outline'
          onClick={() => setLimit((n) => n + pageSize)}
        >
          {t('Show more ({{remaining}} left)', {
            remaining: formatNumber(remaining, locale),
          })}
        </Button>
      )}
    </Dialog>
  )
}
