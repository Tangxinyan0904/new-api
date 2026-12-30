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
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ErrorState } from '@/components/error-state'
import {
  GroupCategoryFilter,
  type GroupCategoryFilterValue,
} from '@/components/group-category-filter'
import { LoadingState } from '@/components/loading-state'
import { GroupSelector } from '@/components/model-group-selector'
import { MultiSelect } from '@/components/multi-select'
import { Label } from '@/components/ui/label'
import { usePricingData } from '@/features/pricing/hooks/use-pricing-data'
import { toIntlLocale } from '@/i18n/languages'
import { apiKeyGroupCategory } from '@/lib/group-pricing'

export function ReviewModelPicker(props: {
  value: string[]
  onChange: (models: string[]) => void
  invalid: boolean
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const catalog = usePricingData()
  const [category, setCategory] = useState<GroupCategoryFilterValue>('All')
  const [group, setGroup] = useState('all')
  const groups = useMemo(() => {
    const names = new Set(
      catalog.models.flatMap((item) => item.enable_groups ?? [])
    )
    return [
      { label: t('All Groups'), value: 'all' },
      ...[...names]
        .sort((a, b) => a.localeCompare(b, locale))
        .map((name) => ({ label: name, value: `group/${name}` })),
    ]
  }, [catalog.models, locale, t])
  const selectedGroup = groups.find((item) => item.value === group) ?? groups[0]
  const { counts, options } = useMemo(() => {
    const names = new Set<string>()
    for (const model of catalog.models) {
      if (
        selectedGroup.value === 'all' ||
        model.enable_groups?.includes(selectedGroup.label)
      ) {
        names.add(model.model_name)
      }
    }
    const counts = new Map<GroupCategoryFilterValue, number>([
      ['All', names.size],
    ])
    const options = []
    for (const name of names) {
      const kind = apiKeyGroupCategory(name)
      counts.set(kind, (counts.get(kind) ?? 0) + 1)
      if (category === 'All' || category === kind) {
        options.push({ value: name, label: name })
      }
    }
    const collator = new Intl.Collator(locale, { numeric: true })
    options.sort((a, b) => collator.compare(a.label, b.label))
    return { counts, options }
  }, [catalog.models, category, selectedGroup, locale])

  if (catalog.isLoading) return <LoadingState size='sm' />
  if (catalog.error) {
    return <ErrorState onRetry={() => void catalog.refetch()} />
  }
  return (
    <div className='review-model-picker min-w-0 space-y-2'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <Label htmlFor='review-models'>{t('Select models')}</Label>
        <GroupSelector
          groups={groups}
          selectedGroup={selectedGroup.value}
          onGroupChange={setGroup}
          disabled={groups.length < 2}
          className='w-auto max-w-48 px-2 sm:max-w-64 [&>span]:block'
        />
      </div>
      <GroupCategoryFilter
        value={category}
        onChange={setCategory}
        counts={counts}
      />
      <MultiSelect
        id='review-models'
        selected={props.value}
        options={options}
        onChange={props.onChange}
        aria-invalid={props.invalid}
        aria-describedby='review-models-hint'
        hideUnlistedOptions
        maxVisibleChips={8}
        placeholder={t('Search models...')}
        emptyText={t('No models found')}
      />
      <p
        className='text-muted-foreground text-xs leading-5'
        id='review-models-hint'
      >
        {t(
          'Choose one or more models from the Model Square. Group filters only narrow the list. Retention and AI review apply to the selected models in every group.'
        )}
      </p>
    </div>
  )
}
