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

import { comparePrices } from '../lib/price-notice'
import type { PricingModel } from '../types'

const model: PricingModel = {
  id: 1,
  model_name: 'gpt-test',
  quota_type: 0,
  model_ratio: 1,
  completion_ratio: 3,
  enable_groups: ['all'],
}
function catalog(groups: Record<string, number>, ...data: PricingModel[]) {
  return { group_ratio: groups, data }
}

describe('price changes since the last visit', () => {
  it('records only a baseline for a first visit and ignores new and removed groups and models', async () => {
    const first = await comparePrices(
      catalog({ basic: 1, retired: 2 }, model, { ...model, model_name: 'old' })
    )
    expect(first.changes).toEqual({ groups: [], models: [] })
    const next = await comparePrices(
      catalog({ basic: 1, new: 0.2 }, model, { ...model, model_name: 'new' }),
      first.snapshot
    )
    expect(next.changes).toEqual({ groups: [], models: [] })
  })
  it('reports only the group rate for changed groups and effective model prices for unchanged groups', async () => {
    const first = await comparePrices(
      catalog({ cheap: 0.1, vip: 0.5, other: 0.25, same: 0.25, free: 0 }, model)
    )
    const next = await comparePrices(
      catalog(
        { cheap: 0.15, vip: 0.5, other: 0.25, same: 0.25, free: 0 },
        { ...model, model_ratio: 2, completion_ratio: 1 }
      ),
      first.snapshot
    )
    expect(next.changes.groups).toEqual([
      { name: 'cheap', before: 0.1, after: 0.15 },
    ])
    expect(next.changes.models).toHaveLength(2)
    expect(next.changes.models).toContainEqual(
      expect.objectContaining({
        name: 'gpt-test',
        groups: ['vip'],
        prices: [
          expect.objectContaining({ label: 'Input', before: 1, after: 2 }),
          expect.objectContaining({ label: 'Output', before: 3, after: 2 }),
        ],
      })
    )
    expect(next.changes.models).toContainEqual(
      expect.objectContaining({
        groups: ['other', 'same'],
        prices: [
          expect.objectContaining({ before: 0.5, after: 1 }),
          expect.objectContaining({ before: 1.5, after: 1 }),
        ],
      })
    )
  })
  it('keeps free prices and sub-cent differences, excluding groups that just gained access', async () => {
    const image = {
      ...model,
      model_name: 'image',
      quota_type: 1,
      model_price: 0.0000011,
      enable_groups: ['art'],
    }
    const first = await comparePrices(
      catalog({ art: 0.01, extra: 1, free: 0, paid: 2 }, image)
    )
    const next = await comparePrices(
      catalog(
        { art: 0.01, extra: 1, free: 2, paid: 0 },
        { ...image, model_price: 0.000001, enable_groups: ['art', 'extra'] }
      ),
      first.snapshot
    )
    expect(next.changes.groups).toEqual([
      { name: 'free', before: 0, after: 2 },
      { name: 'paid', before: 2, after: 0 },
    ])
    expect(next.changes.models).toHaveLength(1)
    const [change] = next.changes.models
    expect(change.groups).toEqual(['art'])
    expect(change.prices[0]).toMatchObject({
      unit: 'request',
      before: 1.1e-8,
      after: 1e-8,
    })
    const zero = await comparePrices(
      catalog({ art: 0.01 }, { ...image, model_price: 0 }),
      next.snapshot
    )
    expect(zero.changes.models[0].prices[0].after).toBe(0)
  })
  it('matches token tiers and fixed image charges by unit, without mixing provider price scales', async () => {
    const text = {
      ...model,
      billing_mode: 'tiered_expr',
      billing_expr:
        'len <= 100 ? tier("short", p * 2 + c * 4 + cr * 0.2) : tier("long", p * 4 + c * 8)',
    }
    const image = {
      ...model,
      model_name: 'draw',
      billing_mode: 'tiered_expr',
      billing_expr: 'tier("image", fixed(0.1)) * image_count',
    }
    const film = {
      ...model,
      model_name: 'film',
      billing_plugin_variants: [
        {
          plugin_key: 'one',
          plugin_name: 'One',
          billing_expr: 'tier("base", u("duration") * 0.5)',
          billing_usage_schema: {
            duration: { type: 'number', unit: 'second' },
          },
        },
        {
          plugin_key: 'two',
          plugin_name: 'Two',
          billing_expr: 'tier("base", u("duration") * 0.3)',
          billing_usage_schema: {
            duration: { type: 'number', unit: 'second' },
          },
        },
      ],
    } satisfies PricingModel
    const first = await comparePrices(catalog({ pro: 0.5 }, text, image, film))
    const [one, two] = film.billing_plugin_variants
    const next = await comparePrices(
      catalog(
        { pro: 0.5 },
        {
          ...text,
          billing_expr: text.billing_expr
            .replace('0.2', '0.3')
            .replace('c * 8', 'c * 6'),
        },
        { ...image, billing_expr: 'tier("image", fixed(0.2)) * image_count' },
        {
          ...film,
          billing_plugin_variants: [
            two,
            { ...one, billing_expr: 'tier("base", u("duration") * 0.2)' },
          ],
        }
      ),
      first.snapshot
    )
    const prices = next.changes.models.flatMap((item) => item.prices)
    expect(prices).toHaveLength(4)
    expect(prices).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tier: 'short',
          unit: 'token',
          before: 0.1,
          after: 0.15,
        }),
        expect.objectContaining({
          tier: 'long',
          unit: 'token',
          before: 4,
          after: 3,
        }),
        expect.objectContaining({ unit: 'image', before: 0.05, after: 0.1 }),
        expect.objectContaining({
          unit: 'second',
          provider: 'One',
          before: 0.25,
          after: 0.1,
        }),
      ])
    )
  })
  it('avoids false increases from roundoff and flags incompatible billing rules without inventing a price', async () => {
    const one = { ...model, model_ratio: 0.1, completion_ratio: 3 }
    const first = await comparePrices(catalog({ allUsers: 0.1 }, one))
    const second = await comparePrices(
      catalog(
        { allUsers: 0.1 },
        { ...one, model_ratio: 0.3, completion_ratio: 1 }
      ),
      first.snapshot
    )
    expect(second.changes.models[0].prices).toHaveLength(1)
    const third = await comparePrices(
      catalog({ allUsers: 0.1 }, { ...one, quota_type: 1, model_price: 1 }),
      second.snapshot
    )
    expect(third.changes.models[0]).toMatchObject({
      pricingChanged: true,
      prices: [],
    })
  })
  it('distinguishes real cache price changes from ordinary input prices and zero', async () => {
    const first = await comparePrices(
      catalog(
        { chat: 1 },
        { ...model, cache_ratio: 0.3, create_cache_ratio: 1.25 }
      )
    )
    const next = await comparePrices(
      catalog(
        { chat: 1 },
        { ...model, cache_ratio: 0, create_cache_ratio: 1.5 }
      ),
      first.snapshot
    )
    expect(next.changes.models[0].prices).toMatchObject([
      { before: 0.6, after: 0 },
      { before: 2.5, after: 3 },
    ])
  })
})

it('compares cache discounts to the normal input rate when added or removed', async () => {
  const regular = {
    ...model,
    billing_mode: 'tiered_expr',
    billing_expr: 'tier("base", p * 4 + c * 8)',
  }
  const special = {
    ...regular,
    billing_expr: 'tier("base", p * 4 + c * 8 + cr * 1)',
  }
  const original = await comparePrices(catalog({ pro: 0.25 }, regular))
  const discount = await comparePrices(
    catalog({ pro: 0.25 }, special),
    original.snapshot
  )
  const removed = await comparePrices(
    catalog({ pro: 0.25 }, regular),
    discount.snapshot
  )
  expect(discount.changes.models[0]).toMatchObject({
    pricingChanged: false,
    prices: [{ before: 1, after: 0.25 }],
  })
  expect(removed.changes.models[0]).toMatchObject({
    pricingChanged: false,
    prices: [{ before: 0.25, after: 1 }],
  })
  const legacy = await comparePrices(catalog({ pro: 1 }, model))
  const lowered = await comparePrices(
    catalog({ pro: 1 }, { ...model, cache_ratio: 0.2 }),
    legacy.snapshot
  )
  expect(lowered.changes.models[0].prices).toMatchObject([
    { before: 2, after: 0.4 },
  ])
})
it('keeps separate time windows and distinguishes an expression change from an access change', async () => {
  const a = {
    ...model,
    billing_mode: 'tiered_expr',
    billing_expr:
      'hour("UTC") < 12 ? tier("am", p * 5 + c * 2) : tier("pm", p * 4 + c * 1)',
  }
  const b = { ...a, billing_expr: a.billing_expr.replace('p * 4', 'p * 3') }
  const first = await comparePrices(catalog({ normal: 1 }, a))
  const second = await comparePrices(catalog({ normal: 1 }, b), first.snapshot)
  expect(second.changes.models[0].prices).toMatchObject([
    { before: 4, after: 3 },
  ])
  expect(
    (await comparePrices(catalog({ normal: 1 }, a), first.snapshot)).changes
      .models
  ).toHaveLength(0)
})
it('keeps a custom rule change visible without storing its source or claiming a direction', async () => {
  const a = {
    ...model,
    billing_mode: 'tiered_expr',
    billing_expr: 'max(p * 3, 10)',
  }
  const first = await comparePrices(catalog({ pro: 1 }, a))
  expect(JSON.stringify(first.snapshot)).not.toContain('max(')
  const second = await comparePrices(
    catalog({ pro: 1 }, { ...a, billing_expr: 'max(p * 5, 10)' }),
    first.snapshot
  )
  expect(second.changes.models).toMatchObject([
    { pricingChanged: true, prices: [] },
  ])
})

it('keeps disabled plugin variants out of the ordinary input prices', async () => {
  const task = {
    ...model,
    billing_plugin_variants: [
      {
        plugin_key: 'unused',
        plugin_name: 'Unused',
        billing_expr: '',
        billing_mode: 'tiered_expr',
        billing_usage_schema: {},
      },
    ],
  } satisfies PricingModel
  const first = await comparePrices(catalog({ chat: 1 }, task))
  const changed = await comparePrices(
    catalog({ chat: 1 }, { ...task, model_ratio: 2 }),
    first.snapshot
  )
  expect(changed.changes.models).toHaveLength(0)
})

it('keeps an old ordinary quote when the API adds a group scope', async () => {
  const groups = { basic: 1, hidden: 1 }
  const first = await comparePrices(catalog(groups, model))
  const next = await comparePrices(
    catalog(groups, {
      ...model,
      ordinary_pricing: true,
      ordinary_pricing_groups: ['basic'],
      model_ratio: 2,
    }),
    first.snapshot
  )
  expect(next.changes.models).toMatchObject([{ groups: ['basic'] }])
})

it('only compares prices for the groups served by each provider', async () => {
  const provider = (key: string, group: string, price: number) => ({
    plugin_key: key,
    plugin_name: key,
    billing_expr: `tier("base", u("seconds") * ${price})`,
    billing_usage_schema: {
      seconds: { type: 'number' as const, unit: 'second' as const },
    },
    enable_groups: [group],
  })
  const film = (price: number) => ({
    ...model,
    enable_groups: ['pro', 'vip', 'basic'],
    ordinary_pricing: true,
    ordinary_pricing_groups: ['basic'],
    billing_plugin_variants: [
      provider('one', 'pro', price),
      provider('two', 'vip', 0.5),
    ],
  })
  const groups = { pro: 1, vip: 1, basic: 1 }
  const first = await comparePrices(catalog(groups, film(0.3)))
  const next = await comparePrices(catalog(groups, film(0.2)), first.snapshot)
  expect(next.changes.models).toMatchObject([
    { groups: ['pro'], prices: [{ provider: 'one', before: 0.3, after: 0.2 }] },
  ])
})
