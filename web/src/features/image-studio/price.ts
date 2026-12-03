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
import { QUOTA_TYPE_VALUES } from '@/features/pricing/constants'
import { readTokenTierChain } from '@/features/pricing/lib/billing-expression/display'
import { compileBillingExpression } from '@/features/pricing/lib/billing-expression/parser'
import { evaluateBillingExpression } from '@/features/pricing/lib/billing-expression/runtime'
import type { PricingModel } from '@/features/pricing/types'

import { isGeminiImageModel, makeImageRequest } from './parameters'

export type ImageStudioQuote =
  | {
      kind: 'fixed'
      baseUSD: number
      totalUSD: number
      unitUSD?: number
      imageCount?: number
    }
  | { kind: 'usage' }
  | { kind: 'free' }
  | { kind: 'unavailable' }

export function getImageStudioQuote(
  model: PricingModel,
  groupRatio: number,
  values: Record<string, string>,
  prompt = '',
  now?: Date
): ImageStudioQuote {
  if (!Number.isFinite(groupRatio) || groupRatio < 0) {
    return { kind: 'unavailable' }
  }
  const name = model.model_name
  const gemini = isGeminiImageModel(name)
  const hasTaskPricing =
    Boolean(model.billing_plugin_variants?.length) ||
    Object.keys(model.billing_usage_schema ?? {}).length > 0
  if (hasTaskPricing && !(gemini && model.ordinary_pricing)) {
    // Native generateContent uses the ordinary relay. On the compatible
    // images endpoint, the selected channel can instead dispatch a task.
    return { kind: 'unavailable' }
  }
  let body: Record<string, unknown>
  try {
    body = makeImageRequest('', model.model_name, prompt.trim(), values).body
  } catch {
    // The form can be between two valid custom dimensions or compression values.
    return { kind: 'unavailable' }
  }
  const count = typeof body.n === 'number' ? body.n : 1
  const tiered = model.billing_mode === 'tiered_expr'
  const expression = tiered ? model.billing_expr : model.image_price_expr
  let perImage = !gemini && !tiered
  let baseUSD: number
  if (expression) {
    const compiled = compileBillingExpression(expression)
    if (
      compiled.status !== 'ready' ||
      compiled.functions.has('header') ||
      compiled.functions.has('u')
    ) {
      return { kind: 'unavailable' }
    }
    if (compiled.variables.has('image_count') && !gemini) {
      // Match ResolveImageBillingRequestInput: only image_count expressions
      // read normalized image billing scalars instead of the posted JSON.
      const legacyDalle = ['dall-e', 'dall-e-2', 'dall-e-3'].includes(name)
      let quality = ''
      if (name === 'dall-e-3') quality = 'standard'
      if (name === 'gpt-image-1') quality = 'auto'
      body = {
        model: name,
        n: count,
        size: body.size ?? (legacyDalle ? '1024x1024' : ''),
        quality: body.quality ?? quality,
      }
      if (tiered) {
        perImage =
          readTokenTierChain(compiled.ast)?.every((tier) => tier.imageCount) ===
          true
      }
    }
    const result = evaluateBillingExpression(compiled, {
      imageCount: count,
      request: { body },
      now,
    })
    if (result.status === 'missing_context') {
      return { kind: groupRatio === 0 ? 'free' : 'usage' }
    }
    if (result.status !== 'success') return { kind: 'unavailable' }
    baseUSD = result.cost / 1_000_000
  } else {
    if (tiered) return { kind: 'unavailable' }
    if (model.quota_type === QUOTA_TYPE_VALUES.TOKEN) {
      if (!Number.isFinite(model.model_ratio) || model.model_ratio < 0) {
        return { kind: 'unavailable' }
      }
      return { kind: groupRatio === 0 ? 'free' : 'usage' }
    }
    if (
      model.quota_type !== QUOTA_TYPE_VALUES.REQUEST ||
      typeof model.model_price !== 'number' ||
      // Older servers omit the legacy size and quality rules.
      (name.startsWith('dall-e') && (body.size || body.quality))
    ) {
      return { kind: 'unavailable' }
    }
    baseUSD = model.model_price * count
  }
  const totalUSD = baseUSD * groupRatio
  if (!Number.isFinite(baseUSD) || baseUSD < 0 || !Number.isFinite(totalUSD)) {
    return { kind: 'unavailable' }
  }
  return perImage
    ? {
        kind: 'fixed',
        baseUSD,
        totalUSD,
        imageCount: count,
        unitUSD: baseUSD / count,
      }
    : { kind: 'fixed', baseUSD, totalUSD }
}
