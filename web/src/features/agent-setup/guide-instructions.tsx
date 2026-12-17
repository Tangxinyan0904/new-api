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
import { CheckCircle2, CircleHelp, ClipboardList, History } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { CodeBlock } from '@/components/ai-elements/code-block'
import { CopyButton } from '@/components/copy-button'
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion'
import { Button } from '@/components/ui/button'
import { TitledCard } from '@/components/ui/titled-card'

import { buildClientSetup, type SetupInput } from './catalog'

export function GuideInstructions(props: SetupInput & { targetName?: string }) {
  const { t } = useTranslation()
  // All previews and file downloads stay masked. Only an explicit copy
  // receives the corresponding snippet built with the opted-in key.
  const visible = buildClientSetup({ ...props, apiKey: 'YOUR_API_KEY' })
  const copyable = props.apiKey ? buildClientSetup(props) : visible

  return (
    <div className='min-w-0 space-y-5'>
      <TitledCard
        iconClassName='guide-panel-icon'
        title={t('Client setup')}
        icon={<ClipboardList aria-hidden />}
        disableHoverEffect
        className='guide-panel guide-recipe min-w-0'
        contentClassName='space-y-4'
      >
        <ol className='guide-instructions'>
          <li>
            {t(
              'Install the client from its official site, then follow the steps below.'
            )}
          </li>
          {visible.instructions.map((instruction, index) => (
            <li key={instruction}>
              {props.targetName && index === 0 && visible.snippets.length > 0
                ? t(
                    'In CC Switch, choose {{app}} and add a provider. Enter the fields below and enable it.',
                    { app: props.targetName }
                  )
                : t(instruction)}
            </li>
          ))}
        </ol>
        <div className='guide-examples'>
          {visible.snippets.map((snippet, index) => {
            const title = t(snippet.label)
            const copyButton = (
              <CopyButton
                value={copyable.snippets[index]?.code ?? snippet.code}
                size='sm'
                aria-label={t('Copy {{section}}', {
                  section: title,
                  interpolation: { escapeValue: false },
                })}
              >
                {t('Copy')}
              </CopyButton>
            )
            if (snippet.field) {
              return (
                <div key={snippet.label} className='guide-param'>
                  <div className='min-w-0'>
                    <div className='text-muted-foreground text-xs'>{title}</div>
                    <code dir='ltr'>{snippet.code}</code>
                  </div>
                  {copyButton}
                </div>
              )
            }
            return (
              <CodeBlock
                key={snippet.label}
                className='guide-code'
                data-command={!snippet.code.includes('\n')}
                showLineNumbers={snippet.code.includes('\n')}
                filename={
                  snippet.label.startsWith('~/')
                    ? snippet.label.split('/').at(-1)
                    : undefined
                }
                code={snippet.code}
                language='text'
                title={title}
                showToolbar
                enableCollapse={false}
              >
                {copyButton}
              </CodeBlock>
            )
          })}
        </div>
      </TitledCard>
      <TitledCard
        iconClassName='guide-panel-icon'
        title={t('Verify the connection')}
        icon={<CheckCircle2 aria-hidden />}
        className='guide-panel guide-verify'
        disableHoverEffect
        inlineAction
        action={
          <Button
            variant='outline'
            role='link'
            size='sm'
            render={
              <Link to='/usage-logs/$section' params={{ section: 'common' }} />
            }
          >
            <History aria-hidden />
            {t('Usage Logs')}
          </Button>
        }
      >
        <p className='text-sm leading-relaxed'>
          {t(
            'Send a short test message in your client, then check the model and status in Usage Logs.'
          )}
        </p>
        <Accordion>
          <AccordionItem value='errors'>
            <AccordionTrigger className='items-center gap-2'>
              <CircleHelp aria-hidden className='size-4 shrink-0' />
              {t('Troubleshooting')}
            </AccordionTrigger>
            <AccordionContent>
              <dl className='guide-errors'>
                <div>
                  <dt>401</dt>
                  <dd>
                    {t(
                      'Check that you replaced YOUR_API_KEY and that the key is active.'
                    )}
                  </dd>
                </div>
                <div>
                  <dt>404</dt>
                  <dd>
                    {t(
                      'Check the protocol and the address. Avoid adding an API version twice.'
                    )}
                  </dd>
                </div>
                <div>
                  <dt>{t('Model')}</dt>
                  <dd>
                    {t(
                      'Check the exact model ID and the models allowed for your key group.'
                    )}
                  </dd>
                </div>
              </dl>
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      </TitledCard>
    </div>
  )
}
