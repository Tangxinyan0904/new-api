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
import { describe, expect, it } from 'vitest'

import type { PricingModel } from '@/features/pricing/types'

import { getImageStudioQuote } from '../price'

const model: PricingModel = {
  id: 1,
  model_name: 'gpt-image-1',
  enable_groups: ['生图'],
  quota_type: 1,
  model_price: 0.25,
  model_ratio: 1,
  completion_ratio: 1,
}

describe('image studio charge estimates', () => {
  it('prices the selected output resolution with the current group rate and honors a fixed override', () => {
    const banana = {
      ...model,
      model_name: 'nano-banana-3',
      billing_mode: 'tiered_expr',
      billing_expr:
        'param("size") == "8K" ? tier("8K", fixed(0.3402)) * image_count : tier("1K", fixed(0.0336)) * image_count',
    }
    expect(getImageStudioQuote(banana, 0.5, {})).toMatchObject({
      kind: 'fixed',
      totalUSD: 0.0168,
    })
    expect(getImageStudioQuote(banana, 0.5, { size: '8K' })).toMatchObject({
      kind: 'fixed',
      totalUSD: 0.1701,
    })
    expect(
      getImageStudioQuote({ ...model, model_name: 'nano-banana-3' }, 0.5, {
        size: '8K',
      })
    ).toMatchObject({ kind: 'fixed', totalUSD: 0.125 })
  })
  it('applies the effective group ratio to the requested number of compatible images', () => {
    expect(getImageStudioQuote(model, 0.5, { n: '3' })).toEqual({
      kind: 'fixed',
      imageCount: 3,
      unitUSD: 0.25,
      baseUSD: 0.75,
      totalUSD: 0.375,
    })
    expect(getImageStudioQuote(model, 0, {})).toMatchObject({
      imageCount: 1,
      totalUSD: 0,
    })
    expect(
      getImageStudioQuote({ ...model, model_price: 0 }, 1, {})
    ).toMatchObject({
      kind: 'fixed',
      totalUSD: 0,
    })
  })

  it('applies a native Gemini request price once and reads its resolution rule from the payload', () => {
    const gemini = { ...model, model_name: 'nano-banana-pro' }
    const values = { n: '4', imageSize: '4K' }
    expect(getImageStudioQuote(gemini, 2, values)).toEqual({
      kind: 'fixed',
      baseUSD: 0.25,
      totalUSD: 0.5,
    })
    expect(
      getImageStudioQuote(
        {
          ...gemini,
          billing_mode: 'tiered_expr',
          billing_expr:
            'param("generationConfig.imageConfig.imageSize") == "4K" ? tier("4K", fixed(0.5)) : tier("base", fixed(0.125))',
        },
        2,
        values
      )
    ).toMatchObject({ kind: 'fixed', totalUSD: 1 })
  })

  it('uses server-provided legacy image factors and does not invent them on an older server', () => {
    const dalle = { ...model, model_name: 'dall-e-3' }
    const values = { quality: 'hd', n: '2' }
    expect(getImageStudioQuote(dalle, 1, values)).toEqual({
      kind: 'unavailable',
    })
    const priced = {
      ...dalle,
      image_price_expr:
        'tier("image",fixed(0.25)) * image_count * (param("quality") == "hd" ? 2 : 1)',
    }
    expect(getImageStudioQuote(priced, 0.5, values)).toEqual({
      kind: 'fixed',
      baseUSD: 0.5,
      totalUSD: 0.25,
      unitUSD: 0.5,
      imageCount: 1,
    })
  })

  it('evaluates fixed expressions against the same request shape as settlement', () => {
    const priced = (billing_expr: string) => ({
      ...model,
      billing_mode: 'tiered_expr',
      billing_expr,
    })
    const form = { output_format: 'png', n: '2' }
    // Without image_count the engine sees the original request, without a quality field.
    expect(
      getImageStudioQuote(
        priced(
          'param("output_format") == "png" && param("quality") == nil ? tier("png",fixed(0.5)) : tier("other",fixed(0.1))'
        ),
        1,
        form
      )
    ).toMatchObject({ totalUSD: 0.5 })
    // image_count switches OpenAI images to the validated scalar snapshot.
    expect(
      getImageStudioQuote(
        priced(
          'tier("image",fixed(0.25)) * image_count * (param("output_format") == nil && param("quality") == "auto" ? 2 : 1)'
        ),
        1,
        form
      )
    ).toMatchObject({ totalUSD: 1 })
  })

  it('distinguishes variable usage, missing metadata, and missing runtime inputs from free generations', () => {
    expect(getImageStudioQuote({ ...model, quota_type: 0 }, 0.5, {})).toEqual({
      kind: 'usage',
    })
    expect(
      getImageStudioQuote(
        {
          ...model,
          billing_mode: 'tiered_expr',
          billing_expr: 'tier("usage", p * 5 + c * 10)',
        },
        1,
        {}
      )
    ).toEqual({ kind: 'usage' })
    expect(
      getImageStudioQuote(
        {
          ...model,
          billing_mode: 'tiered_expr',
          billing_expr:
            'tier("base", fixed(0.1)) * (header("x-special") == "yes" ? 2 : 1)',
        },
        1,
        {}
      )
    ).toEqual({ kind: 'unavailable' })
    expect(
      getImageStudioQuote({ ...model, model_price: undefined }, 1, {})
    ).toEqual({ kind: 'unavailable' })
    expect(getImageStudioQuote(model, Number.NaN, {})).toEqual({
      kind: 'unavailable',
    })
    expect(
      getImageStudioQuote(
        {
          ...model,
          billing_usage_schema: { images: { type: 'number', unit: 'count' } },
        },
        1,
        {}
      )
    ).toEqual({ kind: 'unavailable' })
  })

  it('shows zero for usage-based billing in a free group while keeping invalid pricing unavailable', () => {
    expect(getImageStudioQuote({ ...model, quota_type: 0 }, 0, {})).toEqual({
      kind: 'free',
    })
    expect(
      getImageStudioQuote(
        {
          ...model,
          billing_mode: 'tiered_expr',
          billing_expr: 'tier("usage",c * 8)',
        },
        0,
        {}
      )
    ).toEqual({ kind: 'free' })
    expect(
      getImageStudioQuote({ ...model, quota_type: 0, model_ratio: -1 }, 0, {})
    ).toEqual({ kind: 'unavailable' })
    expect(
      getImageStudioQuote(
        { ...model, billing_mode: 'tiered_expr', billing_expr: 'broken!' },
        0,
        {}
      )
    ).toEqual({ kind: 'unavailable' })
  })

  it('uses the ordinary price only for native Gemini generation on a model shared with a task plugin', () => {
    const shared = {
      ...model,
      ordinary_pricing: true,
      billing_usage_schema: {
        images: { type: 'number' as const, unit: 'count' as const },
      },
    }
    expect(
      getImageStudioQuote({ ...shared, model_name: 'nano-banana-pro' }, 2, {})
    ).toMatchObject({ kind: 'fixed', totalUSD: 0.5 })
    expect(getImageStudioQuote(shared, 2, {})).toEqual({ kind: 'unavailable' })
  })
})
