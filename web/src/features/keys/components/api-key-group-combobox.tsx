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
import { Check, ChevronsUpDown, Layers, LayoutGrid } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import { Label } from '@/components/ui/label'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { useMediaQuery } from '@/hooks'
import {
  apiKeyGroupCategories,
  categorizeApiKeyGroups,
} from '@/lib/group-pricing'
import { getLobeIcon } from '@/lib/lobe-icon'
import { cn } from '@/lib/utils'

import {
  AUTO_GROUP_FRAME_CLASS_NAME,
  AutoGroupFlowBorder,
  GroupRatioBadge,
} from './auto-group-visuals'

const categoryFilters = ['All', ...apiKeyGroupCategories] as const
const categoryIcons = {
  All: <LayoutGrid className='size-4' />,
  GPT: getLobeIcon('OpenAI', 16),
  Claude: getLobeIcon('Claude.Color', 16),
  Gemini: getLobeIcon('Gemini.Color', 16),
  'Chinese models and others': <Layers className='size-4' />,
}

export type ApiKeyGroupOption = {
  value: string
  label: string
  desc?: string
  ratio?: number | string
  recommended?: boolean
  originalRatio?: number
}

type ApiKeyGroupComboboxProps = {
  options: ApiKeyGroupOption[]
  value?: string
  onValueChange: (value: string) => void
  placeholder?: string
  disabled?: boolean
  compact?: boolean
}

export function ApiKeyGroupCombobox({
  options,
  value,
  onValueChange,
  placeholder,
  disabled,
  compact = false,
}: ApiKeyGroupComboboxProps) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [searchValue, setSearchValue] = useState('')
  const [categoryFilter, setCategoryFilter] =
    useState<(typeof categoryFilters)[number]>('All')
  const searchInput = useRef<HTMLInputElement>(null)
  const shouldReduceMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
  const selectedOption = options.find((option) => option.value === value)
  const isAutoSelected = selectedOption?.value === 'auto'

  const matchingGroups = useMemo(() => {
    const search = searchValue.trim().toLowerCase()
    const filtered = search
      ? options.filter((option) => {
          const ratioText = String(option.ratio ?? '').toLowerCase()
          return (
            option.value.toLowerCase().includes(search) ||
            option.label.toLowerCase().includes(search) ||
            option.desc?.toLowerCase().includes(search) ||
            ratioText.includes(search)
          )
        })
      : options
    const auto = filtered.find((option) => option.value === 'auto')
    const categories = categorizeApiKeyGroups(
      filtered.filter((option) => option.value !== 'auto'),
      (option) => option.value,
      (option) => option.ratio
    )
    return auto ? [{ label: null, items: [auto] }, ...categories] : categories
  }, [options, searchValue])
  const visibleGroups =
    categoryFilter === 'All'
      ? matchingGroups
      : matchingGroups.filter((group) => group.label === categoryFilter)

  const handleSelect = (selectedValue: string) => {
    onValueChange(selectedValue)
    setOpen(false)
  }

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen) {
          setSearchValue('')
          setCategoryFilter('All')
        }
        setOpen(nextOpen)
      }}
    >
      <PopoverTrigger
        render={
          <Button
            type='button'
            variant={compact ? 'apiKeyAction' : 'outline'}
            role='combobox'
            aria-expanded={open}
            data-auto-group-effect={isAutoSelected ? 'trigger' : undefined}
            disabled={disabled}
            className={cn(
              'active:bg-background data-popup-open:border-ring data-popup-open:bg-background data-popup-open:ring-ring/20 relative w-full justify-between gap-2 text-start shadow-none transition-[background-color,border-color,box-shadow] duration-150 data-popup-open:ring-[3px]',
              compact
                ? 'h-auto min-h-8 px-3 py-1 text-xs'
                : 'border-input bg-muted/40 hover:bg-muted/55 hover:text-foreground h-auto min-h-14 rounded-lg px-3 py-2 sm:min-h-20 sm:gap-3 sm:px-4 sm:py-3',
              isAutoSelected &&
                cn(
                  AUTO_GROUP_FRAME_CLASS_NAME,
                  'hover:border-primary/55 data-popup-open:border-primary/55 data-popup-open:ring-primary/20'
                )
            )}
          />
        }
      >
        {isAutoSelected && (
          <AutoGroupFlowBorder shouldReduceMotion={shouldReduceMotion} />
        )}
        <span
          className={cn(
            'flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2',
            !compact && 'sm:gap-3'
          )}
        >
          <span className='min-w-0 flex-1 basis-16'>
            <span className='block font-medium break-words whitespace-normal'>
              {selectedOption?.label || placeholder || t('Select a group')}
              {selectedOption?.recommended && (
                <Badge
                  variant='secondary'
                  className='ms-1 align-middle text-[10px]'
                >
                  {t('Recommended')}
                </Badge>
              )}
            </span>
            {!compact && selectedOption?.desc && (
              <span className='text-muted-foreground block text-[11px] break-words whitespace-normal sm:text-xs'>
                {selectedOption.desc}
              </span>
            )}
          </span>
          <span className='max-w-full min-w-0'>
            <GroupRatioBadge
              ratio={selectedOption?.ratio}
              originalRatio={selectedOption?.originalRatio}
              isAuto={isAutoSelected}
              shouldReduceMotion={shouldReduceMotion}
            />
          </span>
        </span>
        <ChevronsUpDown
          aria-hidden='true'
          className='size-4 shrink-0 opacity-50'
        />
      </PopoverTrigger>
      <PopoverContent
        className={cn(
          'data-closed:zoom-out-100 data-open:zoom-in-100 data-[side=bottom]:slide-in-from-top-0 data-[side=left]:slide-in-from-right-0 data-[side=right]:slide-in-from-left-0 data-[side=top]:slide-in-from-bottom-0 w-[var(--anchor-width)] overflow-hidden rounded-xl p-0 shadow-lg data-closed:duration-75 data-open:duration-100',
          '@container max-h-[var(--available-height)] max-w-[var(--available-width)] gap-0',
          compact && 'min-w-[min(20rem,var(--available-width))]'
        )}
        initialFocus={(interaction) =>
          interaction === 'touch' ? true : searchInput.current
        }
        onWheel={(event) => event.stopPropagation()}
        onTouchMove={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <RadioGroup
          value={categoryFilter}
          onValueChange={(value) => {
            const next = categoryFilters.find((category) => category === value)
            if (next) setCategoryFilter(next)
          }}
          aria-label={t('Filter by group category')}
          className='grid min-w-0 shrink-0 grid-cols-2 gap-1.5 border-b p-2 @min-[32rem]:grid-cols-5'
        >
          {categoryFilters.map((category) => (
            <Label
              key={category}
              className={cn(
                'border-border hover:bg-accent has-data-checked:border-primary/50 has-data-checked:bg-primary/5 min-h-8 cursor-pointer gap-1.5 rounded-full border px-2 py-1 text-xs leading-tight',
                category === 'All' && 'col-span-2 @min-[32rem]:col-span-1'
              )}
            >
              <span
                aria-hidden='true'
                className='flex size-4 shrink-0 items-center justify-center'
              >
                {categoryIcons[category]}
              </span>
              <span className='min-w-0 flex-1'>{t(category)}</span>
              <RadioGroupItem value={category} />
            </Label>
          ))}
        </RadioGroup>
        <Command shouldFilter={false} className='min-h-0'>
          <CommandInput
            ref={searchInput}
            placeholder={t('Search...')}
            value={searchValue}
            onValueChange={setSearchValue}
          />
          <CommandList className='max-h-[min(360px,calc(var(--available-height)-3rem))]'>
            <CommandEmpty>{t('No group found.')}</CommandEmpty>
            {visibleGroups.map((group) => (
              <CommandGroup
                key={group.label ?? 'auto'}
                heading={group.label ? t(group.label) : undefined}
              >
                {group.items.map((option) => {
                  const isAutoOption = option.value === 'auto'

                  return (
                    <CommandItem
                      key={option.value}
                      value={option.value}
                      data-auto-group-effect={
                        isAutoOption ? 'option' : undefined
                      }
                      onSelect={() => handleSelect(option.value)}
                      className={cn(
                        'data-[selected=true]:bg-muted flex-wrap items-start gap-2 rounded-lg px-3 py-3 transition-colors sm:gap-3',
                        isAutoOption &&
                          cn(
                            AUTO_GROUP_FRAME_CLASS_NAME,
                            'border-primary/35 data-[selected=true]:border-primary/55'
                          )
                      )}
                    >
                      {isAutoOption && (
                        <AutoGroupFlowBorder
                          shouldReduceMotion={shouldReduceMotion}
                        />
                      )}
                      <Check
                        aria-hidden='true'
                        className={cn(
                          'mt-0.5 size-4',
                          value === option.value ? 'opacity-100' : 'opacity-0'
                        )}
                      />
                      <span className='min-w-0 flex-1 basis-20'>
                        <span className='block font-medium break-words whitespace-normal'>
                          {option.label}
                          {option.recommended && (
                            <Badge
                              variant='secondary'
                              className='ms-1 align-middle text-[10px]'
                            >
                              {t('Recommended')}
                            </Badge>
                          )}
                        </span>
                        {option.desc && (
                          <span className='text-muted-foreground block text-xs break-words whitespace-normal'>
                            {option.desc}
                          </span>
                        )}
                      </span>
                      <GroupRatioBadge
                        ratio={option.ratio}
                        originalRatio={option.originalRatio}
                        isAuto={isAutoOption}
                        shouldReduceMotion={shouldReduceMotion}
                      />
                    </CommandItem>
                  )
                })}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
