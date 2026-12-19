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
import { ChevronsUpDown } from 'lucide-react'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { useMediaQuery } from '@/hooks'
import { cn } from '@/lib/utils'

import { ApiKeyGroupMenu } from './api-key-group-menu'
import {
  AUTO_GROUP_FRAME_CLASS_NAME,
  AutoGroupFlowBorder,
  GroupRatioBadge,
} from './auto-group-visuals'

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
  const searchInput = useRef<HTMLInputElement>(null)
  const shouldReduceMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
  const selectedOption = options.find((option) => option.value === value)
  const isAutoSelected = selectedOption?.value === 'auto'

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            type='button'
            variant={compact ? 'apiKeyAction' : 'outline'}
            role='combobox'
            aria-label={
              selectedOption
                ? `${t('Group')} ${selectedOption.label}`
                : placeholder || t('Select a group')
            }
            aria-expanded={open}
            data-auto-group-effect={isAutoSelected ? 'trigger' : undefined}
            disabled={disabled}
            className={cn(
              'active:bg-background data-popup-open:border-ring data-popup-open:bg-background data-popup-open:ring-ring/20 relative w-full justify-between gap-2 text-start shadow-none transition-[background-color,border-color,box-shadow] duration-150 data-popup-open:ring-[3px]',
              compact
                ? 'h-auto min-h-8 px-3 py-1 text-xs'
                : 'border-input bg-muted/40 hover:bg-muted/55 hover:text-foreground h-auto min-h-14 rounded-lg px-3 py-2 sm:gap-3 sm:px-4 sm:py-3',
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
        className='api-key-group-picker data-closed:zoom-out-100 data-open:zoom-in-100 data-[side=bottom]:slide-in-from-top-0 data-[side=top]:slide-in-from-bottom-0 @container max-h-[var(--available-height)] gap-0 overflow-hidden p-1 data-closed:duration-75 data-open:duration-100'
        sideOffset={7}
        collisionPadding={10}
        initialFocus={(interaction) =>
          interaction === 'touch' ? true : searchInput.current
        }
        onWheel={(event) => event.stopPropagation()}
        onTouchMove={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <ApiKeyGroupMenu
          options={options}
          value={value}
          searchInput={searchInput}
          shouldReduceMotion={shouldReduceMotion}
          onSelect={(group) => {
            onValueChange(group)
            setOpen(false)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}
