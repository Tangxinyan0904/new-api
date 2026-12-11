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
import { ArrowLeft, BookOpen, FileKey, History } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { PublicLayout } from '@/components/layout'
import { Button } from '@/components/ui/button'

import { AGENT_CLIENTS } from './catalog'
import type { AgentGuideKeyScope } from './guide-context'
import { GuideDetail } from './guide-detail'
import { GuideDirectory } from './guide-directory'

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
  const [preferredModel, setModel] = useState('')
  const client = AGENT_CLIENTS.find((c) => c.id === props.agent)
  return (
    <PublicLayout>
      <div className='mx-auto max-w-6xl space-y-5 pb-8'>
        <header className='flex flex-wrap items-end justify-between gap-4'>
          <div className='space-y-2'>
            <div className='text-muted-foreground flex items-center gap-2 text-sm'>
              <BookOpen aria-hidden className='size-4' />
              {t('Documentation')}
            </div>
            <h1 className='text-2xl font-bold tracking-tight sm:text-3xl'>
              {client ? client.name : t('Client setup guide')}
            </h1>
            <p className='text-muted-foreground max-w-2xl text-sm'>
              {client
                ? t(
                    'Configure this client with your API address, key and model.'
                  )
                : t(
                    'Choose a client to see its setup instructions and configuration examples.'
                  )}
            </p>
          </div>
          <nav
            aria-label={t('Guide navigation')}
            className='flex flex-wrap gap-2'
          >
            {client && (
              <Button
                variant='outline'
                size='sm'
                onClick={() => props.onAgentChange(undefined)}
              >
                <ArrowLeft aria-hidden />
                {t('All clients')}
              </Button>
            )}
            <Button
              variant='outline'
              size='sm'
              role='link'
              render={<Link to='/keys' />}
            >
              <FileKey aria-hidden />
              {t('API Keys')}
            </Button>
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
          </nav>
        </header>
        {!client && (
          <section
            aria-label={t('Getting started')}
            className='bg-card rounded-2xl border p-4 sm:p-5'
          >
            <ol className='grid gap-3 md:grid-cols-3'>
              {[
                t('Create an API key and choose its group.'),
                t('Choose your client and apply its settings.'),
                t('Send a test message and check Usage Logs.'),
              ].map((step, index) => (
                <li key={step} className='flex items-center gap-2 text-sm'>
                  <span
                    aria-hidden
                    className='bg-primary/10 text-primary grid size-6 shrink-0 place-items-center rounded-full font-semibold'
                  >
                    {index + 1}
                  </span>
                  {step}
                </li>
              ))}
            </ol>
            <p className='text-muted-foreground mt-3 border-t pt-3 text-xs leading-relaxed'>
              {t(
                'For Claude, Codex or Gemini, you can also use Import to CC Switch in the actions menu for your API key.'
              )}
            </p>
          </section>
        )}
        {client ? (
          <GuideDetail
            key={client.id}
            client={client}
            preferredModel={preferredModel}
            onModelChange={setModel}
            renderKeyPicker={props.renderKeyPicker}
          />
        ) : (
          <GuideDirectory
            unknownClient={Boolean(props.agent)}
            onSelect={props.onAgentChange}
          />
        )}
      </div>
    </PublicLayout>
  )
}
