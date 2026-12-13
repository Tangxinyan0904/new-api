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
import { Layers, LayoutGrid } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { formatNumber } from '@/lib/format'
import { apiKeyGroupCategories } from '@/lib/group-pricing'
import { getLobeIcon } from '@/lib/lobe-icon'
import { cn } from '@/lib/utils'

const categoryFilters = ['All', ...apiKeyGroupCategories] as const
const categoryIcons = {
  All: <LayoutGrid className='size-4' />,
  GPT: getLobeIcon('OpenAI', 16),
  Claude: getLobeIcon('Claude.Color', 16),
  Gemini: getLobeIcon('Gemini.Color', 16),
  'Chinese models and others': <Layers className='size-4' />,
}

export type GroupCategoryFilterValue = (typeof categoryFilters)[number]

export function GroupCategoryFilter(props: {
  value: GroupCategoryFilterValue
  onChange: (value: GroupCategoryFilterValue) => void
  counts?: ReadonlyMap<GroupCategoryFilterValue, number>
}) {
  const { t } = useTranslation()
  return (
    <RadioGroup
      value={props.value}
      onValueChange={(value) => {
        const next = categoryFilters.find((category) => category === value)
        if (next) props.onChange(next)
      }}
      aria-label={t('Filter by group category')}
      className={
        props.counts
          ? 'grid min-w-0 grid-cols-6 gap-1.5 sm:flex sm:w-auto sm:flex-wrap sm:gap-2'
          : 'grid min-w-0 shrink-0 grid-cols-2 gap-1.5 border-b p-2 @min-[32rem]:grid-cols-5'
      }
    >
      {categoryFilters.map((category) => (
        <Label
          key={category}
          className={cn(
            'border-border hover:bg-accent has-data-checked:border-primary/50 has-data-checked:bg-primary/5 min-h-8 cursor-pointer gap-1.5 rounded-full border px-2 py-1 text-xs leading-tight',
            !props.counts &&
              category === 'All' &&
              'col-span-2 @min-[32rem]:col-span-1',
            props.counts &&
              'relative col-span-2 min-w-0 justify-center text-slate-600 has-focus-visible:ring-2 has-focus-visible:ring-sky-500 has-data-checked:border-sky-300 has-data-checked:bg-sky-50 has-data-checked:text-sky-800 sm:px-3 sm:text-[13px] dark:text-slate-300 dark:has-data-checked:border-sky-600 dark:has-data-checked:bg-sky-900/40 dark:has-data-checked:text-sky-200',
            props.counts &&
              (category === 'Gemini' ||
                category === 'Chinese models and others') &&
              'col-span-3'
          )}
        >
          <span
            aria-hidden='true'
            className='flex size-4 shrink-0 items-center justify-center'
          >
            {categoryIcons[category]}
          </span>
          <span
            className={cn(
              'min-w-0',
              props.counts
                ? 'text-center tabular-nums [overflow-wrap:anywhere]'
                : 'flex-1'
            )}
          >
            {props.counts
              ? `${t(category)} ${formatNumber(props.counts.get(category) ?? 0)}`
              : t(category)}
          </span>
          <RadioGroupItem
            value={category}
            className={props.counts ? 'sr-only absolute size-px' : undefined}
          />
        </Label>
      ))}
    </RadioGroup>
  )
}
