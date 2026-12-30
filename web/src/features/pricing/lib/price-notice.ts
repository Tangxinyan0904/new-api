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
import type { PriceSnapshot } from '@/stores/price-notice-store'

import { EXCLUDED_GROUPS } from '../constants'
import type { PricingData, PricingModel } from '../types'
import { noticePrices, type NoticePrice } from './notice-prices'
import { supportsGroup } from './plugin-pricing'

export type PriceDifference = { before: number; after: number }
export type ModelPriceChange = {
  name: string
  groups: string[]
  ratio: number
  prices: (NoticePrice & PriceDifference)[]
  pricingChanged: boolean
}
export type PriceChanges = {
  groups: ({ name: string } & PriceDifference)[]
  models: ModelPriceChange[]
}
export type NoticeCatalog = Pick<PricingData, 'data' | 'group_ratio'>

// A group price is applied only once. Drop floating-point noise from legacy
// products such as 0.1 * 3 without rounding small charges to cents.
function effectivePrice(base: number, ratio: number): number {
  return Number((base * ratio).toPrecision(14))
}

// Groups sharing the same set of providers can share a snapshot. The order
// of providers in the API response must not change the identity of a quote.
function scopedQuotes(model: PricingModel, groups: string[]) {
  const providers = model.billing_plugin_variants ?? []
  if (model.price_unavailable || groups.length === 0) return []
  if (!providers.length && model.ordinary_pricing_groups) {
    // Keep the previous visit's model key when only visibility changed.
    const available = groups.filter((group) =>
      supportsGroup(model.ordinary_pricing_groups, group)
    )
    return available.length ? [{ id: model.model_name, model, available }] : []
  }
  if (
    !model.ordinary_pricing_groups &&
    !providers.some((p) => p.enable_groups)
  ) {
    return [{ id: model.model_name, model, available: groups }]
  }
  const quotes = new Map<
    string,
    { id: string; model: PricingModel; available: string[] }
  >()
  for (const group of groups) {
    const ordinary =
      model.ordinary_pricing &&
      supportsGroup(model.ordinary_pricing_groups, group)
    const variants = providers.filter((p) =>
      supportsGroup(p.enable_groups, group)
    )
    if (!ordinary && !variants.length) continue
    const id = JSON.stringify([
      model.model_name,
      !!ordinary,
      variants.map((p) => p.plugin_key).sort(),
    ])
    const existing = quotes.get(id)
    if (existing) {
      existing.available.push(group)
      continue
    }
    quotes.set(id, {
      id,
      model: {
        ...model,
        ordinary_pricing: ordinary,
        billing_plugin_variants: variants,
      },
      available: [group],
    })
  }
  return [...quotes.values()]
}

export async function comparePrices(
  catalog: NoticeCatalog,
  previous?: PriceSnapshot
): Promise<{ snapshot: PriceSnapshot; changes: PriceChanges }> {
  const changes: PriceChanges = { groups: [], models: [] }
  const groups = Object.fromEntries(
    Object.entries(catalog.group_ratio).filter(
      ([name]) => !EXCLUDED_GROUPS.includes(name)
    )
  )
  const unchanged = new Set<string>()
  for (const [name, after] of Object.entries(groups)) {
    if (!previous || !Object.hasOwn(previous.groups, name)) continue
    const before = previous.groups[name]
    if (before !== after) changes.groups.push({ name, before, after })
    else if (after > 0) unchanged.add(name)
  }

  const models: PriceSnapshot['models'] = Object.create(null)
  const quotes = catalog.data.flatMap((model) => {
    const enabled = model.enable_groups.includes('all')
      ? Object.keys(groups)
      : model.enable_groups.filter((group) => Object.hasOwn(groups, group))
    return scopedQuotes(model, enabled)
  })
  for (const { id, model, available } of quotes) {
    const name = model.model_name
    const { prices, rule } = await noticePrices(model)
    const amounts = Object.fromEntries(
      prices.map((price) => [price.key, price.value])
    )
    models[id] = { groups: available, prices: amounts, rule }
    if (!previous || !Object.hasOwn(previous.models, id)) continue
    const old = previous.models[id]
    // Do not manufacture a rise from a new model, a new route or a unit
    // switch. Show a separate rule notice when no like-for-like quote exists.
    const pricingChanged =
      old.rule !== rule ||
      Object.keys(old.prices).length !== prices.length ||
      prices.some((price) => !Object.hasOwn(old.prices, price.key))
    const comparable = prices.filter((price) => {
      if (
        !Object.hasOwn(old.prices, price.key) ||
        old.prices[price.key] === price.value
      ) {
        return false
      }
      // When both visits charge the input price for cache reads, the input
      // row already explains the full change.
      return (
        !price.inputKey ||
        old.prices[price.key] !== old.prices[price.inputKey] ||
        price.value !== amounts[price.inputKey]
      )
    })
    if (!pricingChanged && !comparable.length) continue

    // Group identical prices together without leaking names that the caller
    // can no longer select. Different effective ratios always get their own rows.
    const byRatio = new Map<number, string[]>()
    for (const group of available) {
      if (!unchanged.has(group) || !old.groups.includes(group)) continue
      const ratio = groups[group]
      const names = byRatio.get(ratio) ?? []
      names.push(group)
      byRatio.set(ratio, names)
    }
    for (const [ratio, names] of byRatio) {
      const lines = comparable.flatMap((price) => {
        const before = effectivePrice(old.prices[price.key], ratio)
        const after = effectivePrice(price.value, ratio)
        if (
          before === after ||
          !Number.isFinite(before) ||
          !Number.isFinite(after)
        ) {
          return []
        }
        return [{ ...price, before, after }]
      })
      if (lines.length || pricingChanged) {
        changes.models.push({
          name,
          groups: names,
          ratio,
          prices: lines,
          pricingChanged,
        })
      }
    }
  }
  return { snapshot: { groups, models }, changes }
}
