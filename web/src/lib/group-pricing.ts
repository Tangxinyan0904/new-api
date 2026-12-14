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
const groupCategories = ['Claude', 'GPT', 'Other'] as const
type GroupCategory = (typeof groupCategories)[number]

export const apiKeyGroupCategories = [
  'GPT',
  'Claude',
  'Gemini',
  'Chinese models and others',
] as const
export type ApiKeyGroupCategory = (typeof apiKeyGroupCategories)[number]

const nameOrder = new Intl.Collator(undefined, { numeric: true })
type GroupRatio = number | string | null | undefined

function sortableRatio(value: GroupRatio): number {
  if (value == null || (typeof value === 'string' && value.trim() === '')) {
    return Infinity
  }
  const ratio = Number(value)
  return Number.isFinite(ratio) ? ratio : Infinity
}

export function apiKeyGroupCategory(groupName: string): ApiKeyGroupCategory {
  const name = groupName.toLowerCase()
  if (name.includes('claude')) return 'Claude'
  if (name.includes('gpt') || name.includes('codex')) return 'GPT'
  if (name.includes('gemini')) return 'Gemini'
  return 'Chinese models and others'
}

function categorizeGroups<T, Category extends string>(
  items: readonly T[],
  getName: (item: T) => string,
  getRatio: (item: T) => GroupRatio,
  categoryOrder: readonly Category[],
  getCategory: (groupName: string) => Category
): { label: Category; items: T[] }[] {
  const categories = new Map<Category, T[]>()
  for (const item of items) {
    const category = getCategory(getName(item))
    const bucket = categories.get(category)
    if (bucket) bucket.push(item)
    else categories.set(category, [item])
  }
  return categoryOrder.flatMap((label) => {
    const bucket = categories.get(label)
    if (!bucket) return []
    bucket.sort(
      (a, b) =>
        sortableRatio(getRatio(a)) - sortableRatio(getRatio(b)) ||
        nameOrder.compare(getName(a), getName(b))
    )
    return [{ label, items: bucket }]
  })
}

export function categorizePricingGroups<T>(
  items: readonly T[],
  getName: (item: T) => string,
  getRatio: (item: T) => GroupRatio
): { label: GroupCategory; items: T[] }[] {
  return categorizeGroups(items, getName, getRatio, groupCategories, (name) => {
    const category = apiKeyGroupCategory(name)
    return category === 'Claude' || category === 'GPT' ? category : 'Other'
  })
}

export function categorizeApiKeyGroups<T>(
  items: readonly T[],
  getName: (item: T) => string,
  getRatio: (item: T) => GroupRatio
): { label: ApiKeyGroupCategory; items: T[] }[] {
  return categorizeGroups(
    items,
    getName,
    getRatio,
    apiKeyGroupCategories,
    apiKeyGroupCategory
  )
}
