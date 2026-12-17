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

import { BookOpenCheck, Laptop, Search, Smartphone, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/empty-state'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'

import { AGENT_CLIENTS, allProtocols, type GuideProtocol } from './catalog'
import { GuideAddressField } from './guide-address'
import { GuideClientCard } from './guide-client-card'
import {
  initialDirectoryFilters,
  type DirectoryFilters,
  type GuideAddress,
} from './guide-context'
import { protocolLabels } from './guide-labels'
import { matchingTargets, normalizeSearch } from './guide-targets'

interface DirectoryProps {
  onSelect: (id: string) => void
  unknownClient?: boolean
  filters: DirectoryFilters
  onFilter: (next: DirectoryFilters) => void
  address: GuideAddress
  mobileProtocol: GuideProtocol
  onMobileProtocolChange: (value: GuideProtocol) => void
}

export function GuideDirectory(props: DirectoryProps) {
  const { t, i18n } = useTranslation()
  const { device, category, search } = props.filters
  const mobile = device === 'mobile'
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const labels = {
    all: t('All'),
    terminal: t('Terminal'),
    ide: 'IDE',
    extension: t('Editor extensions'),
    desktop: t('Desktop apps'),
    mobile: t('Mobile apps'),
  }
  const deviceClients = AGENT_CLIENTS.filter((c) => c.device === device)
  const categories = [...new Set(deviceClients.map((c) => c.category))]
  const term = normalizeSearch(search)
  const matches = deviceClients.filter((client) => {
    if (!term) return true
    const keywords = [client.name, client.id, ...client.protocols]
    if (client.id === 'ccswitch-ecosystem') {
      if (matchingTargets(term).length) return true
      keywords.push('CCS')
    }
    return keywords.some((word) => normalizeSearch(word).includes(term))
  })
  const clients = matches.filter(
    (c) => category === 'all' || c.category === category
  )

  return (
    <>
      <section
        className='guide-directory'
        aria-labelledby='guide-directory-title'
      >
        <div className='guide-directory-head'>
          <h2 className='guide-section-title' id='guide-directory-title'>
            {t('Choose your client')}
          </h2>
          <div role='group' aria-label={t('Device')} className='guide-segment'>
            {(['desktop', 'mobile'] as const).map((d) => {
              const Icon = d === 'desktop' ? Laptop : Smartphone
              return (
                <Button
                  key={d}
                  variant='ghost'
                  size='sm'
                  aria-pressed={device === d}
                  onClick={() => {
                    if (device !== d) props.onFilter(initialDirectoryFilters(d))
                  }}
                >
                  <Icon aria-hidden />
                  {d === 'desktop' ? t('Computer') : t('Mobile')}
                </Button>
              )
            })}
          </div>
          <div className='guide-search relative'>
            <Search
              aria-hidden
              className='pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2'
            />
            <Input
              aria-label={t('Search clients')}
              placeholder={t('Search clients')}
              value={search}
              onChange={(e) =>
                props.onFilter({ ...props.filters, search: e.target.value })
              }
            />
            {search && (
              <Button
                aria-label={t('Clear search')}
                className='absolute end-1.5 top-1/2 -translate-y-1/2'
                variant='ghost'
                size='icon-xs'
                onClick={() => props.onFilter({ ...props.filters, search: '' })}
              >
                <X aria-hidden />
              </Button>
            )}
          </div>
        </div>
        {props.unknownClient && (
          <p role='status' className='text-muted-foreground my-3 text-sm'>
            {t('This client guide is unavailable. Choose a client below.')}
          </p>
        )}
        {mobile ? (
          <div className='guide-mobile-options'>
            <GuideAddressField address={props.address} />
            <div className='grid gap-2'>
              <span className='text-sm font-medium'>{t('Protocol')}</span>
              <div
                className='guide-segment'
                role='group'
                aria-label={t('Protocol')}
              >
                {allProtocols.map((id) => (
                  <Button
                    variant='ghost'
                    size='sm'
                    key={id}
                    aria-pressed={props.mobileProtocol === id}
                    onClick={() => props.onMobileProtocolChange(id)}
                  >
                    {protocolLabels[id]}
                  </Button>
                ))}
              </div>
            </div>
            {props.mobileProtocol === 'gemini' && (
              <p className='text-muted-foreground col-span-full text-xs leading-relaxed'>
                {t(
                  'Chatbox adds the Gemini API version automatically. Paste the address without /v1beta.'
                )}
              </p>
            )}
          </div>
        ) : (
          <div
            role='group'
            aria-label={t('Client category')}
            className='guide-categories'
          >
            {(['all', ...categories] as const).map((id) => {
              const count =
                id === 'all'
                  ? matches.length
                  : matches.filter((c) => c.category === id).length
              return (
                <Button
                  key={id}
                  variant='ghost'
                  size='sm'
                  aria-pressed={category === id}
                  onClick={() =>
                    props.onFilter({ ...props.filters, category: id })
                  }
                >
                  {labels[id]}
                  <span aria-hidden='true'>{formatNumber(count, locale)}</span>
                </Button>
              )
            })}
          </div>
        )}

        {clients.length === 0 ? (
          <EmptyState
            icon={Search}
            title={t('No matching clients')}
            className='min-h-40'
            action={
              <Button
                variant='outline'
                onClick={() => props.onFilter(initialDirectoryFilters(device))}
              >
                {t('Clear filters')}
              </Button>
            }
          />
        ) : (
          <ul className='guide-grid' data-device={device}>
            {clients.map((client) => (
              <GuideClientCard
                key={client.id}
                client={client}
                onSelect={props.onSelect}
                mobileProtocol={props.mobileProtocol}
                baseURL={props.address.baseURL}
              />
            ))}
          </ul>
        )}
      </section>
      <section aria-label={t('Getting started')} className='guide-start'>
        <h2 className='guide-section-title'>
          <BookOpenCheck aria-hidden className='size-5' />
          {t('Getting started')}
        </h2>
        <ol>
          {[
            t('Create an API key and choose its group.'),
            t('Choose your client and apply its settings.'),
            t('Send a test message and check Usage Logs.'),
          ].map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        {!mobile && (
          <p>
            {t(
              'For Claude, Codex or Gemini, you can also use Import to CC Switch in the actions menu for your API key.'
            )}
          </p>
        )}
      </section>
    </>
  )
}
