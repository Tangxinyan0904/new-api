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

import {
  ArrowRight,
  Blocks,
  Code2,
  Laptop,
  LayoutGrid,
  Monitor,
  Search,
  Smartphone,
  Terminal,
} from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/empty-state'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { TitledCard } from '@/components/ui/titled-card'

import { AGENT_CLIENTS, type ClientGuide } from './catalog'
import { protocolLabels } from './guide-labels'

const categoryIcons = {
  terminal: Terminal,
  ide: Code2,
  extension: Blocks,
  desktop: Monitor,
  mobile: Smartphone,
}

export function GuideDirectory(props: {
  onSelect: (id: string) => void
  unknownClient?: boolean
}) {
  const { t } = useTranslation()
  const [device, setDevice] = useState<ClientGuide['device']>(() =>
    /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
    (/Macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
      ? 'mobile'
      : 'desktop'
  )
  const [category, setCategory] = useState<ClientGuide['category'] | 'all'>(
    'all'
  )
  const [search, setSearch] = useState('')
  const categoryLabels = {
    terminal: t('Terminal'),
    ide: 'IDE',
    extension: t('Editor extensions'),
    desktop: t('Desktop apps'),
    mobile: t('Mobile apps'),
  }
  const deviceClients = AGENT_CLIENTS.filter((c) => c.device === device)
  const categories = [...new Set(deviceClients.map((c) => c.category))]
  const term = search.trim().toLowerCase()
  const clients = deviceClients.filter(
    (c) =>
      (category === 'all' || c.category === category) &&
      c.name.toLowerCase().includes(term)
  )

  return (
    <TitledCard
      title={t('Choose your client')}
      icon={<LayoutGrid aria-hidden />}
      disableHoverEffect
    >
      <div className='space-y-4'>
        {props.unknownClient && (
          <p role='status' className='text-muted-foreground text-sm'>
            {t('This client guide is unavailable. Choose a client below.')}
          </p>
        )}
        <div className='flex flex-wrap items-center justify-between gap-3'>
          <div
            role='group'
            aria-label={t('Device')}
            className='bg-muted flex flex-wrap gap-1 rounded-xl p-1'
          >
            {(['desktop', 'mobile'] as const).map((d) => {
              const Icon = d === 'desktop' ? Laptop : Smartphone
              return (
                <Button
                  key={d}
                  size='sm'
                  variant={device === d ? 'default' : 'ghost'}
                  aria-pressed={device === d}
                  onClick={() => {
                    setDevice(d)
                    setCategory('all')
                  }}
                >
                  <Icon aria-hidden />
                  {d === 'desktop' ? t('Computer') : t('Mobile')}
                </Button>
              )
            })}
          </div>
          <div className='relative w-full sm:max-w-xs'>
            <Search
              aria-hidden
              className='text-muted-foreground pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2'
            />
            <Input
              aria-label={t('Search clients')}
              placeholder={t('Search clients')}
              className='ps-9'
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>
        {categories.length > 1 && (
          <div
            role='group'
            aria-label={t('Client category')}
            className='flex flex-wrap gap-1.5'
          >
            {(['all', ...categories] as const).map((c) => (
              <Button
                key={c}
                size='sm'
                aria-pressed={category === c}
                variant={category === c ? 'secondary' : 'ghost'}
                onClick={() => setCategory(c)}
              >
                {c === 'all' ? t('All') : categoryLabels[c]}
              </Button>
            ))}
          </div>
        )}
        {clients.length === 0 ? (
          <EmptyState
            title={t('No matching clients')}
            className='min-h-40'
            action={
              <Button
                variant='outline'
                onClick={() => {
                  setSearch('')
                  setCategory('all')
                }}
              >
                {t('Clear filters')}
              </Button>
            }
          />
        ) : (
          <div className='grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3'>
            {clients.map((c) => {
              const Icon = categoryIcons[c.category]
              return (
                <Button
                  key={c.id}
                  variant='outline'
                  className='h-auto w-full min-w-0 justify-start gap-3 rounded-xl px-4 py-3 text-start whitespace-normal'
                  onClick={() => props.onSelect(c.id)}
                >
                  <span className='bg-muted text-muted-foreground grid size-10 shrink-0 place-items-center rounded-lg'>
                    <Icon aria-hidden className='size-5' />
                  </span>
                  <span className='flex min-w-0 flex-1 flex-col gap-1.5'>
                    <span className='font-semibold break-words'>{c.name}</span>
                    <span className='flex flex-wrap gap-1'>
                      {c.protocols.map((p) => (
                        <Badge
                          key={p}
                          variant='secondary'
                          className='text-[10px]'
                        >
                          {protocolLabels[p]}
                        </Badge>
                      ))}
                    </span>
                  </span>
                  <ArrowRight
                    className='text-muted-foreground size-4 shrink-0'
                    aria-hidden
                  />
                </Button>
              )
            })}
          </div>
        )}
      </div>
    </TitledCard>
  )
}
