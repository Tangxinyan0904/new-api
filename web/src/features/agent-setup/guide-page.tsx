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

import { Link } from '@tanstack/react-router'
import {
  ArrowLeft,
  BookOpen,
  ExternalLink,
  FileKey,
  History,
} from 'lucide-react'
import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useTranslation } from 'react-i18next'

import { PublicLayout } from '@/components/layout'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'

import '@/styles/elaina/guide.css'

import { AGENT_CLIENTS, type GuideProtocol } from './catalog'
import { GuideBrand } from './guide-brand'
import {
  initialDirectoryFilters,
  type AgentGuideKeyScope,
  useGuideAddress,
} from './guide-context'
import { GuideDirectory } from './guide-directory'
import { matchingTargets } from './guide-targets'

const GuideDetail = lazy(() =>
  import('./guide-detail').then((m) => ({ default: m.GuideDetail }))
)

export type GuideKeyPickerRenderer = (
  apply: (key: string, scope?: AgentGuideKeyScope) => void
) => ReactNode

interface GuidePageProps {
  agent?: string
  onAgentChange: (id: string | undefined) => void
  renderKeyPicker?: GuideKeyPickerRenderer
}

export function GuidePage(props: GuidePageProps) {
  const { t } = useTranslation()
  const [preferredModels, setPreferredModels] = useState<
    Record<string, string>
  >({})
  const client = AGENT_CLIENTS.find((c) => c.id === props.agent)
  const [filters, setFilters] = useState(() =>
    initialDirectoryFilters(client?.device)
  )
  const [mobileProtocol, setMobileProtocol] = useState<GuideProtocol>('openai')
  const address = useGuideAddress()
  const heading = useRef<HTMLHeadingElement>(null)
  const previous = useRef(client?.id)
  const apps =
    client?.id === 'ccswitch-ecosystem' ? matchingTargets(filters.search) : []

  useEffect(() => {
    if (previous.current !== client?.id) {
      const target = client
        ? heading.current
        : document.querySelector<HTMLButtonElement>(
            `#guide-client-${previous.current}`
          )
      target?.focus()
      previous.current = client?.id
    }
  }, [client])

  return (
    <div data-slot='client-guide' className='guide-journal'>
      <PublicLayout showMainContainer={false}>
        <main className='guide-main mx-auto w-full min-w-0'>
          <header className='guide-cover' data-detail={Boolean(client)}>
            <div className='guide-cover-content'>
              {client ? (
                <Button
                  variant='ghost'
                  size='sm'
                  className='guide-back'
                  onClick={() => props.onAgentChange(undefined)}
                >
                  <ArrowLeft aria-hidden />
                  {t('All clients')}
                </Button>
              ) : (
                <div className='guide-caption'>
                  <BookOpen aria-hidden className='size-4' />
                  {t('Documentation')}
                </div>
              )}
              <h1 ref={heading} tabIndex={-1} className='guide-title'>
                {client && <GuideBrand client={client} />}
                {client ? client.name : t('Client setup guide')}
              </h1>
              <p className='guide-intro'>
                {client
                  ? t(
                      'Configure this client with your API address, key and model.'
                    )
                  : t(
                      'Choose a client to see its setup instructions and configuration examples.'
                    )}
              </p>
              <nav
                aria-label={t('Guide navigation')}
                className='guide-links flex flex-wrap gap-2.5'
              >
                <Button
                  variant='pay'
                  size='sm'
                  role='link'
                  render={<Link to='/keys' />}
                >
                  <FileKey aria-hidden />
                  {t('API Keys')}
                </Button>
                {client ? (
                  <Button
                    variant='outline'
                    role='link'
                    size='sm'
                    render={
                      <a
                        href={client.url}
                        target='_blank'
                        rel='noopener noreferrer'
                      />
                    }
                  >
                    <ExternalLink aria-hidden />
                    {t('Official site')}
                  </Button>
                ) : (
                  <Button
                    variant='outline'
                    size='sm'
                    role='link'
                    render={
                      <Link
                        to='/usage-logs/$section'
                        params={{ section: 'common' }}
                      />
                    }
                  >
                    <History aria-hidden />
                    {t('Usage Logs')}
                  </Button>
                )}
              </nav>
            </div>
          </header>
          {client ? (
            <Suspense
              fallback={
                <Skeleton
                  role='status'
                  aria-label={t('Loading...')}
                  className='h-72 w-full rounded-2xl'
                />
              }
            >
              <GuideDetail
                key={client.id}
                client={client}
                initialTarget={apps.length === 1 ? apps[0] : undefined}
                address={address}
                mobileProtocol={mobileProtocol}
                onMobileProtocolChange={setMobileProtocol}
                preferredModels={preferredModels}
                onModelChange={(profile, model) =>
                  setPreferredModels((prev) => ({ ...prev, [profile]: model }))
                }
                renderKeyPicker={props.renderKeyPicker}
              />
            </Suspense>
          ) : (
            <GuideDirectory
              unknownClient={Boolean(props.agent)}
              filters={filters}
              onFilter={setFilters}
              onSelect={props.onAgentChange}
              address={address}
              mobileProtocol={mobileProtocol}
              onMobileProtocolChange={setMobileProtocol}
            />
          )}
        </main>
      </PublicLayout>
    </div>
  )
}
