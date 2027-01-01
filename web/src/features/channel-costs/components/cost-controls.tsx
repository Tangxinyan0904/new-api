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

import { Layers, Search } from 'lucide-react'
import type { ReactNode } from 'react'

import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from '@/components/ui/input-group'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { apiKeyGroupCategory } from '@/lib/group-pricing'
import { getLobeIcon } from '@/lib/lobe-icon'

export function CostSwitch<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: T
  options: ReadonlyArray<readonly [T, string]>
  onChange: (value: T) => void
}) {
  return (
    <ToggleGroup
      size='sm'
      className='cost-switch'
      aria-label={label}
      value={[value]}
      onValueChange={(next) => {
        const choice = options.find(([key]) => key === next[0])
        if (choice) onChange(choice[0])
      }}
    >
      {options.map(([key, name]) => (
        <ToggleGroupItem key={key} value={key}>
          {name}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}

export function CostSearch({
  value,
  onChange,
  label,
}: {
  value: string
  onChange: (value: string) => void
  label: string
}) {
  return (
    <InputGroup className='cost-search'>
      <InputGroupInput
        type='search'
        placeholder={label}
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <InputGroupAddon>
        <Search aria-hidden='true' />
      </InputGroupAddon>
    </InputGroup>
  )
}

export function CostIdentity({
  name,
  subtitle,
  brand = name,
}: {
  name: string
  subtitle?: ReactNode
  brand?: string
}) {
  const category = apiKeyGroupCategory(brand)
  let logo = {
    GPT: 'OpenAI',
    Claude: 'Claude.Color',
    Gemini: 'Gemini.Color',
    'Chinese models and others': '',
  }[category]
  if (/codex/i.test(brand)) logo = 'Codex.Color'
  if (/deepseek/i.test(brand)) logo = 'DeepSeek.Color'
  return (
    <span className='cost-identity'>
      <span className='cost-logo' aria-hidden='true'>
        {logo ? getLobeIcon(logo, 18) : <Layers size={17} />}
      </span>
      <span className='min-w-0'>
        <span className='block truncate font-medium' title={name}>
          {name}
        </span>
        {subtitle && <small className='block truncate'>{subtitle}</small>}
      </span>
    </span>
  )
}

export function Profit({
  value,
  money,
}: {
  value: number
  money: (value: number) => string
}) {
  return (
    <span className={value < 0 ? 'cost-loss' : 'cost-profit'}>
      {money(value)}
    </span>
  )
}
