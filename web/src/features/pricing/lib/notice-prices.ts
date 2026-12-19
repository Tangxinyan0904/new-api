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
import { sha256Hex } from '@/lib/sha256'

import type { BillingUsageFieldSchema, PricingModel, PriceType } from '../types'
import { splitBillingExprAndRequestRules } from './billing-expr'
import {
  getDynamicPriceTerms,
  getDynamicPricingTiers,
  isDynamicPricingModel,
  isUnconfiguredTaskUsageModel,
  type DynamicPriceEntry,
} from './dynamic-price'
import { withOrdinaryPricing, withPluginPricing } from './plugin-pricing'
import { calculateTokenPrice } from './price'

export type NoticePrice = {
  key: string
  label: string
  unit: DynamicPriceEntry['unit']
  value: number
  field?: BillingUsageFieldSchema
  provider?: string
  tier?: string
  inputKey?: string
}

const tokenFields: [PriceType, string, string][] = [
  ['input', 'p', 'Input'],
  ['output', 'c', 'Output'],
  ['cache', 'cr', 'Cache Read'],
  ['create_cache', 'cc', 'Cache Write'],
  ['image', 'img', 'Image In'],
  ['audio_input', 'ai', 'Audio In'],
  ['audio_output', 'ao', 'Audio Out'],
]

// Preserve the source unit. A per-call charge and a token price can never be
// compared, even if the model name and the numeric value happen to match.
function basePrices(model: PricingModel): NoticePrice[] {
  if (isUnconfiguredTaskUsageModel(model)) return []
  if (model.quota_type === 1) {
    if (model.model_price == null) return []
    return [
      {
        key: 'fixed',
        unit: 'request',
        label: 'Per-call',
        value: model.model_price,
      },
    ]
  }
  return tokenFields.flatMap(([type, key, label]) => {
    const value = calculateTokenPrice(model, type, 1)
    if (!Number.isFinite(value)) return []
    return [{ key, unit: 'token' as const, label, value }]
  })
}

// A cache read without separate pricing costs the normal input rate. Keep
// that baseline to compare discounts even when the catalog hides equal rates.
function scopedPrices(
  fields: NoticePrice[],
  providerKey: string,
  provider: string,
  scope = '',
  tier?: string
): NoticePrice[] {
  const input = fields.find(
    (field) => field.key === 'p' && field.unit === 'token' && !field.field
  )
  if (input && !fields.some((field) => field.key === 'cr')) {
    fields.push({
      key: 'cr',
      label: 'Cache Read',
      unit: 'token',
      value: input.value,
    })
  }
  return fields.map((field) => ({
    ...field,
    key: JSON.stringify([providerKey, scope, field.unit, field.key]),
    inputKey:
      input && field.key === 'cr'
        ? JSON.stringify([providerKey, scope, 'token', 'p'])
        : undefined,
    provider,
    tier,
  }))
}

/** Compare every time window and provider in the model square. */
export async function noticePrices(model: PricingModel) {
  const providers = model.billing_plugin_variants ?? []
  const sources = providers.map((variant) => ({
    key: variant.plugin_key,
    name: variant.plugin_name,
    model: withPluginPricing(model, variant),
  }))
  if (!providers.length || model.ordinary_pricing) {
    sources.unshift({
      key: '',
      name: '',
      model: model.ordinary_pricing ? withOrdinaryPricing(model) : model,
    })
  }
  const prices: NoticePrice[] = []
  const rules: string[] = []
  for (const source of sources) {
    const current = source.model
    // An empty provider expression is the catalog's unconfigured state.
    if (
      source.key &&
      current.billing_mode === 'tiered_expr' &&
      !current.billing_expr
    ) {
      continue
    }
    if (!isDynamicPricingModel(current)) {
      prices.push(...scopedPrices(basePrices(current), source.key, source.name))
      if (current.image_price_expr) {
        const { requestRuleExpr } = splitBillingExprAndRequestRules(
          current.image_price_expr
        )
        if (requestRuleExpr) rules.push(requestRuleExpr)
      }
      continue
    }
    const tiers = getDynamicPricingTiers(current)
    const { requestRuleExpr } = splitBillingExprAndRequestRules(
      current.billing_expr ?? ''
    )
    // Request-dependent and custom expressions do not always have a single
    // unit price. Retain a fingerprint; never save or display the raw rule.
    if (!tiers.length || requestRuleExpr) {
      rules.push(
        JSON.stringify([
          source.key,
          tiers.length ? requestRuleExpr : current.billing_expr,
        ])
      )
    }
    for (const tier of tiers) {
      const scope =
        tiers.length === 1
          ? ''
          : JSON.stringify([tier.conditions, tier.conditionText ?? ''])
      const entries = getDynamicPriceTerms(tier, {
        modelName: model.model_name,
        usageSchema: current.billing_usage_schema,
      })
      const fields = entries.map((entry) => ({
        key: entry.key,
        label: entry.shortLabel,
        unit: entry.unit,
        value: entry.value,
        field:
          entry.labelKind === 'schema'
            ? current.billing_usage_schema?.[entry.field]
            : undefined,
      }))
      prices.push(
        ...scopedPrices(
          fields,
          source.key,
          source.name,
          scope,
          tiers.length > 1 ? tier.label : undefined
        )
      )
    }
  }
  const rule = rules.length
    ? await sha256Hex(JSON.stringify(rules.sort()))
    : null
  return { prices, rule }
}
