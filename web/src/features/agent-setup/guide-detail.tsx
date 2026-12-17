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

import { Cable, KeyRound } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Field, FieldLabel, FieldError } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { TitledCard } from '@/components/ui/titled-card'

import {
  isGuideModelID,
  type ClientGuide,
  type GuideProtocol,
  type GuideShell,
} from './catalog'
import { GuideAddressField } from './guide-address'
import {
  useAgentGuideContext,
  type AgentGuideKeyScope,
  type GuideAddress,
} from './guide-context'
import { GuideInstructions } from './guide-instructions'
import { protocolLabels } from './guide-labels'
import type { GuideKeyPickerRenderer } from './guide-page'
import {
  ccSwitchTargets,
  type GuideEndpoint,
  type SwitchTarget,
} from './guide-targets'

const shells: Record<GuideShell, string> = {
  unix: 'Bash / Zsh',
  powershell: 'PowerShell',
  cmd: 'CMD',
}

function detectShell(): GuideShell {
  return /Windows/i.test(navigator.userAgent) ? 'powershell' : 'unix'
}

interface DetailProps {
  client: ClientGuide
  initialTarget?: SwitchTarget
  address: GuideAddress
  mobileProtocol: GuideProtocol
  onMobileProtocolChange: (next: GuideProtocol) => void
  renderKeyPicker?: GuideKeyPickerRenderer
  preferredModels: Readonly<Record<string, string>>
  onModelChange: (profile: string, model: string) => void
}

export function GuideDetail(props: DetailProps) {
  const { t } = useTranslation()
  const mobile = props.client.device === 'mobile'
  const [target, setTarget] = useState<SwitchTarget | undefined>(() =>
    props.client.id === 'ccswitch-ecosystem'
      ? (props.initialTarget ?? ccSwitchTargets[0])
      : undefined
  )
  const endpoints: readonly GuideEndpoint[] =
    target?.endpoints ?? props.client.protocols
  const [desktopProtocol, setProtocol] = useState<GuideEndpoint>(endpoints[0])
  const protocol = mobile ? props.mobileProtocol : desktopProtocol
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

  // Scope manual choices to the client or CC Switch app. Recheck the current
  // protocol and key permissions before reusing a model.
  const profile = target?.id ?? props.client.id
  const preferred = props.preferredModels[profile]
  const family = target?.family ?? props.client.family
  const suggested = family && guide.models.find((id) => family.test(id))
  const model =
    guide.models.find((m) => m === preferred) ??
    suggested ??
    guide.models[0] ??
    (allowManual && !invalidModel ? manualModel : '')

  return (
    <div className='guide-detail grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(18rem,0.85fr)_minmax(0,1.65fr)]'>
      <TitledCard
        iconClassName='guide-panel-icon'
        title={t('Connection settings')}
        icon={<Cable aria-hidden />}
        disableHoverEffect
        className='guide-panel guide-settings min-w-0'
        contentClassName='space-y-4'
      >
        {target && (
          <Field>
            <FieldLabel htmlFor='setup-target'>{t('Target app')}</FieldLabel>
            <NativeSelect
              id='setup-target'
              value={target.id}
              onChange={(event) => {
                const app = ccSwitchTargets.find(
                  (a) => a.id === event.target.value
                )
                if (!app) return
                setTarget(app)
                setProtocol(app.endpoints[0])
                setManualModel('')
              }}
            >
              {ccSwitchTargets.map((app) => (
                <NativeSelectOption value={app.id} key={app.id}>
                  {app.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
        )}
        <Field>
          <FieldLabel htmlFor='setup-protocol'>{t('Protocol')}</FieldLabel>
          <NativeSelect
            id='setup-protocol'
            value={protocol}
            onChange={(e) => {
              const next = endpoints.find((p) => p === e.target.value)
              if (!next || next === protocol) return
              if (mobile && next !== 'openai-response') {
                props.onMobileProtocolChange(next)
              } else {
                setProtocol(next)
              }
              setManualModel('')
            }}
          >
            {endpoints.map((p) => (
              <NativeSelectOption key={p} value={p}>
                {target && p === 'openai'
                  ? 'OpenAI Chat Completions'
                  : protocolLabels[p]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        <GuideAddressField address={props.address} />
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
              onChange={(e) => props.onModelChange(profile, e.target.value)}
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
        <div className='guide-key space-y-2'>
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
      <GuideInstructions
        clientId={props.client.id}
        protocol={protocol === 'openai-response' ? 'openai' : protocol}
        baseURL={props.address.baseURL}
        model={model}
        apiKey={credential.key}
        shell={shell}
        targetName={target?.name}
      />
    </div>
  )
}
