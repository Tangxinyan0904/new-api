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

import { ArrowRight } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { CopyButton } from '@/components/copy-button'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'

import {
  buildClientSetup,
  type ClientGuide,
  type GuideProtocol,
} from './catalog'
import { GuideBrand } from './guide-brand'
import { protocolLabels } from './guide-labels'

interface ClientCardProps {
  client: ClientGuide
  onSelect: (id: string) => void
  mobileProtocol: GuideProtocol
  baseURL: string
}

export function GuideClientCard(props: ClientCardProps) {
  const { t } = useTranslation()
  const client = props.client
  const mobile = client.device === 'mobile'
  const summaryId = `guide-summary-${client.id}`
  // Derive this preview from the same recipe the client page will use.
  const url = mobile
    ? buildClientSetup({
        clientId: client.id,
        protocol: props.mobileProtocol,
        baseURL: props.baseURL,
        model: '',
        apiKey: '',
        shell: 'unix',
      }).snippets.find((item) => item.label === 'Base URL')?.code
    : undefined

  return (
    <li className='guide-client' data-client={client.id}>
      <Button
        id={`guide-client-${client.id}`}
        aria-label={client.name}
        aria-describedby={summaryId}
        variant='ghost'
        className='guide-client-link'
        onClick={() => props.onSelect(client.id)}
      >
        <GuideBrand client={client} />
        <span className='guide-client-info'>
          <span className='guide-client-name'>{client.name}</span>
          <span className='guide-client-summary' id={summaryId}>
            {mobile ? client.summary : t(client.summary)}
          </span>
          {!mobile && (
            <span className='guide-protocols flex flex-wrap gap-1.5'>
              {client.protocols.map((protocol) => (
                <Badge
                  key={protocol}
                  data-protocol={protocol}
                  variant='secondary'
                >
                  {protocolLabels[protocol]}
                </Badge>
              ))}
            </span>
          )}
        </span>
        <ArrowRight className='guide-client-arrow size-4' aria-hidden />
      </Button>
      {mobile && url && (
        <div className='guide-client-address'>
          <code dir='ltr'>{url}</code>
          <CopyButton
            value={url}
            aria-label={t('Copy {{client}} Base URL', { client: client.name })}
            size='sm'
          >
            {t('Copy')}
          </CopyButton>
        </div>
      )}
    </li>
  )
}
