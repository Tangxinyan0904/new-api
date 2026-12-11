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
  Cable,
  CheckCircle2,
  CircleHelp,
  ClipboardList,
  ExternalLink,
  KeyRound,
} from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { CodeBlock } from '@/components/ai-elements/code-block'
import { CopyButton } from '@/components/copy-button'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel, FieldError } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { TitledCard } from '@/components/ui/titled-card'

import {
  buildClientSetup,
  isGuideModelID,
  type ClientGuide,
  type GuideProtocol,
  type GuideShell,
} from './catalog'
import { useAgentGuideContext, type AgentGuideKeyScope } from './guide-context'
import { protocolLabels } from './guide-labels'
import type { GuideKeyPickerRenderer } from './guide-page'

const shells: Record<GuideShell, string> = {
  unix: 'Bash / Zsh',
  powershell: 'PowerShell',
  cmd: 'CMD',
}
const mask = 'YOUR_API_KEY'

function detectShell(): GuideShell {
  return /Windows/i.test(navigator.userAgent) ? 'powershell' : 'unix'
}

interface DetailProps {
  client: ClientGuide
  renderKeyPicker?: GuideKeyPickerRenderer
  preferredModel?: string
  onModelChange: (model: string) => void
}

export function GuideDetail(props: DetailProps) {
  const { t } = useTranslation()
  const [preferredProtocol, setProtocol] = useState<GuideProtocol>(
    props.client.protocols[0]
  )
  const protocol =
    props.client.protocols.find((p) => p === preferredProtocol) ??
    props.client.protocols[0]
  const [shell, setShell] = useState<GuideShell>(detectShell)
  const [credential, setCredential] = useState<{
    key: string
    scope?: AgentGuideKeyScope
  }>({ key: '' })
  const guide = useAgentGuideContext(
    protocol,
    props.client.id,
    credential.scope
  )
  const [manualModel, setManualModel] = useState('')
  const allowManual =
    guide.models.length === 0 &&
    !guide.modelsLoading &&
    !credential.scope?.model_limits_enabled
  const invalidModel =
    allowManual && manualModel !== '' && !isGuideModelID(manualModel)
  const model =
    guide.models.find((m) => m === props.preferredModel) ??
    guide.models[0] ??
    (allowManual && !invalidModel ? manualModel : '')
  const config = {
    clientId: props.client.id,
    protocol,
    baseURL: guide.baseURL,
    model,
    apiKey: mask,
    shell,
  }
  const visible = buildClientSetup(config)
  // The DOM and translated text always receive the placeholder version.
  const copyable = credential.key
    ? buildClientSetup({ ...config, apiKey: credential.key })
    : visible

  return (
    <div className='grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(16rem,0.85fr)_minmax(0,1.65fr)]'>
      <TitledCard
        title={t('Connection settings')}
        icon={<Cable aria-hidden />}
        disableHoverEffect
        className='min-w-0'
        contentClassName='space-y-4'
      >
        <Field>
          <FieldLabel htmlFor='setup-protocol'>{t('Protocol')}</FieldLabel>
          <NativeSelect
            id='setup-protocol'
            value={protocol}
            onChange={(e) => {
              const next = props.client.protocols.find(
                (p) => p === e.target.value
              )
              if (next && next !== protocol) {
                setProtocol(next)
                setManualModel('')
              }
            }}
          >
            {props.client.protocols.map((p) => (
              <NativeSelectOption key={p} value={p}>
                {protocolLabels[p]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        <Field>
          <FieldLabel htmlFor='setup-address'>{t('API address')}</FieldLabel>
          <NativeSelect
            id='setup-address'
            value={guide.baseURL}
            onChange={(e) => guide.setBaseURL(e.target.value)}
          >
            {guide.addresses.map((a) => (
              <NativeSelectOption key={a.url} value={a.url}>
                {a.name ? `${a.name} · ${a.url}` : a.url}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        <Field>
          <FieldLabel htmlFor='setup-model'>{t('Model')}</FieldLabel>
          {allowManual ? (
            <>
              <Input
                id='setup-model'
                placeholder='YOUR_MODEL_ID'
                value={manualModel}
                maxLength={256}
                autoComplete='off'
                spellCheck={false}
                aria-invalid={invalidModel}
                aria-describedby={
                  invalidModel ? 'setup-model-error' : undefined
                }
                onChange={(e) => setManualModel(e.target.value)}
              />
              {invalidModel && (
                <FieldError id='setup-model-error'>
                  {t('Enter a valid model ID.')}
                </FieldError>
              )}
            </>
          ) : (
            <NativeSelect
              id='setup-model'
              value={model}
              disabled={guide.models.length === 0}
              onChange={(e) => props.onModelChange(e.target.value)}
            >
              {guide.models.length === 0 && (
                <NativeSelectOption value=''>
                  {guide.modelsLoading
                    ? t('Loading...')
                    : t('Use a model from your API key group')}
                </NativeSelectOption>
              )}
              {guide.models.map((name) => (
                <NativeSelectOption key={name} value={name}>
                  {name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          )}
        </Field>
        {props.client.shellSelectable && (
          <Field>
            <FieldLabel htmlFor='setup-shell'>{t('Shell')}</FieldLabel>
            <NativeSelect
              id='setup-shell'
              value={shell}
              onChange={(e) => {
                const next = e.target.value
                if (
                  next === 'cmd' ||
                  next === 'unix' ||
                  next === 'powershell'
                ) {
                  setShell(next)
                }
              }}
            >
              {Object.entries(shells).map(([id, label]) => (
                <NativeSelectOption key={id} value={id}>
                  {label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
        )}
        <div className='bg-muted/30 space-y-2 rounded-xl border p-3'>
          <div className='flex items-center gap-2 text-sm font-medium'>
            <KeyRound aria-hidden className='size-4' />
            {t('API Key')}
          </div>
          <p className='text-muted-foreground text-xs'>
            {credential.key
              ? t('Your key is included only when you copy a configuration.')
              : t(
                  'Replace YOUR_API_KEY in the example with a key from your API Keys page.'
                )}
          </p>
          {guide.isSignedIn &&
            props.renderKeyPicker?.((key, scope) => {
              setManualModel('')
              setCredential({ key, scope })
            })}
        </div>
      </TitledCard>

      <div className='min-w-0 space-y-5'>
        <TitledCard
          title={t('Client setup')}
          icon={<ClipboardList aria-hidden />}
          disableHoverEffect
          className='min-w-0'
          contentClassName='space-y-4'
          action={
            <Button
              variant='outline'
              role='link'
              size='sm'
              render={
                <a
                  href={props.client.url}
                  target='_blank'
                  rel='noopener noreferrer'
                />
              }
            >
              {t('Official site')}
              <ExternalLink aria-hidden />
            </Button>
          }
        >
          <p className='text-muted-foreground text-sm'>
            {t(
              'Install the client from its official site, then follow the steps below.'
            )}
          </p>
          <ol className='space-y-3'>
            {visible.instructions.map((instruction, index) => (
              <li key={instruction} className='flex gap-3 text-sm leading-6'>
                <span
                  aria-hidden='true'
                  className='bg-primary/10 text-primary grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold'
                >
                  {index + 1}
                </span>
                <span>{t(instruction)}</span>
              </li>
            ))}
          </ol>
          {visible.snippets.map((snippet, index) => (
            <CodeBlock
              key={snippet.label}
              code={snippet.code}
              language='text'
              title={t(snippet.label)}
              showToolbar
              enableCollapse={false}
            >
              <CopyButton
                value={copyable.snippets[index]?.code ?? snippet.code}
                size='sm'
                aria-label={t('Copy {{section}}', {
                  section: t(snippet.label),
                  interpolation: { escapeValue: false },
                })}
              >
                {t('Copy')}
              </CopyButton>
            </CodeBlock>
          ))}
        </TitledCard>
        <TitledCard
          title={t('Verify the connection')}
          icon={<CheckCircle2 aria-hidden />}
          disableHoverEffect
        >
          <p className='text-sm'>
            {t(
              'Send a short test message in your client, then check the model and status in Usage Logs.'
            )}
          </p>
          <Button
            variant='link'
            role='link'
            className='px-0'
            render={
              <Link to='/usage-logs/$section' params={{ section: 'common' }} />
            }
          >
            {t('Usage Logs')}
          </Button>
          <div className='bg-muted/40 text-muted-foreground mt-2 flex gap-2 rounded-xl p-3 text-xs leading-relaxed'>
            <CircleHelp aria-hidden className='mt-0.5 size-4 shrink-0' />
            <p>
              {t(
                'For a 401 error, check your API key. For an unavailable model, check the exact model ID and your key group. For a 404 error, check the API address and protocol.'
              )}
            </p>
          </div>
        </TitledCard>
      </div>
    </div>
  )
}
