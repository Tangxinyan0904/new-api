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
import { useMutation } from '@tanstack/react-query'
import { Check, Copy, Loader2 } from 'lucide-react'
import { useState, useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { BadgeCell } from '@/components/data-table'
import { MaskedValueTrigger } from '@/components/masked-value-display'
import { StatusBadge } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { toIntlLocale } from '@/i18n/languages'
import { copyToClipboard } from '@/lib/copy-to-clipboard'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

import { updateApiKeyGroup } from '../api'
import { ERROR_MESSAGES, SUCCESS_MESSAGES } from '../constants'
import type { ApiKey, ApiKeyActivity, ApiKeyGroupUpdateData } from '../types'
import {
  ApiKeyGroupCombobox,
  type ApiKeyGroupOption,
} from './api-key-group-combobox'
import { useApiKeys } from './api-keys-provider'

function getGroupUpdatePayload(
  apiKey: ApiKey,
  group: string
): ApiKeyGroupUpdateData {
  return {
    group,
    auto_groups: group === 'auto' ? (apiKey.auto_groups ?? []) : [],
    cross_group_retry: group === 'auto' ? !!apiKey.cross_group_retry : false,
  }
}

function ensureCurrentGroupOption(
  options: ApiKeyGroupOption[],
  apiKey: ApiKey,
  fallbackLabel: string
): ApiKeyGroupOption[] {
  const currentGroup = apiKey.group || ''
  if (options.some((option) => option.value === currentGroup)) return options

  return [
    {
      value: currentGroup,
      label: currentGroup || fallbackLabel,
      desc: currentGroup || fallbackLabel,
    },
    ...options,
  ]
}

export function ApiKeyCell({ apiKey }: { apiKey: ApiKey }) {
  const { t } = useTranslation()
  const {
    resolveRealKey,
    resolvedKeys,
    loadingKeys,
    copiedKeyId,
    markKeyCopied,
  } = useApiKeys()
  const [popoverOpen, setPopoverOpen] = useState(false)

  const isLoading = !!loadingKeys[apiKey.id]
  const resolvedFullKey = resolvedKeys[apiKey.id]
  const isCopied = copiedKeyId === apiKey.id
  const maskedKey = `sk-${apiKey.key}`

  const handlePopoverOpen = useCallback(
    (open: boolean) => {
      setPopoverOpen(open)
      if (open && !resolvedFullKey) {
        resolveRealKey(apiKey.id)
      }
    },
    [resolvedFullKey, resolveRealKey, apiKey.id]
  )

  const handleCopy = useCallback(async () => {
    const realKey = resolvedFullKey || (await resolveRealKey(apiKey.id))
    if (!realKey) return

    const ok = await copyToClipboard(realKey)
    if (ok) markKeyCopied(apiKey.id)
  }, [resolvedFullKey, resolveRealKey, apiKey.id, markKeyCopied])

  const loadingLabel = t('Loading...')
  const copiedLabel = t('Copied!')
  let copyState = 'ready'
  let copyIcon = <Copy className='size-3.5' />
  let copyLabel = t('Copy')
  let copyTooltip = t('Copy API key')
  if (isLoading) {
    copyState = 'loading'
    copyIcon = <Loader2 className='size-3.5 animate-spin' />
    copyLabel = loadingLabel
    copyTooltip = loadingLabel
  } else if (isCopied) {
    copyState = 'copied'
    copyIcon = <Check className='size-3.5 text-green-600' />
    copyLabel = copiedLabel
    copyTooltip = copiedLabel
  }

  return (
    <div className='flex w-full max-w-full min-w-0 items-center gap-2'>
      <Popover open={popoverOpen} onOpenChange={handlePopoverOpen}>
        <PopoverTrigger render={<MaskedValueTrigger className='flex-1' />}>
          <span className='truncate'>{maskedKey}</span>
        </PopoverTrigger>
        <PopoverContent
          className='w-auto max-w-[min(90vw,28rem)]'
          align='start'
        >
          <div className='space-y-2'>
            <p className='text-muted-foreground text-xs'>{t('Full API Key')}</p>
            {isLoading ? (
              <div className='flex items-center gap-2 py-2'>
                <Loader2 className='size-3.5 animate-spin' />
                <span className='text-muted-foreground text-xs'>
                  {t('Loading...')}
                </span>
              </div>
            ) : (
              <input
                readOnly
                value={resolvedFullKey || maskedKey}
                autoFocus
                onFocus={(e) => e.target.select()}
                className='bg-muted/50 w-full min-w-[280px] rounded-md border px-3 py-2 font-mono text-xs outline-none'
              />
            )}
          </div>
        </PopoverContent>
      </Popover>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant='apiKeyAction'
              size='xs'
              data-copy-state={copyState}
              data-loading-label={loadingLabel}
              data-copied-label={copiedLabel}
              aria-busy={isLoading || undefined}
              className='h-7 w-24 shrink-0 px-2 hover:translate-y-0 hover:scale-100'
              onClick={handleCopy}
              disabled={isLoading}
            />
          }
        >
          <span className='contents'>
            {copyIcon}
            <span className='min-w-0 truncate' aria-live='polite'>
              {copyLabel}
            </span>
          </span>
        </TooltipTrigger>
        <TooltipContent>{copyTooltip}</TooltipContent>
      </Tooltip>
    </div>
  )
}

type ApiKeyRestrictionProps = {
  apiKey: ApiKey
  detailsTrigger?: 'hover' | 'click'
}

export function ModelLimitsCell(props: ApiKeyRestrictionProps) {
  const { t } = useTranslation()
  const models = props.apiKey.model_limits_enabled
    ? (props.apiKey.model_limits || '').split(',').filter(Boolean)
    : []

  return (
    <ApiKeyRestrictionCell
      items={models}
      label={t('{{count}} models', { count: models.length })}
      title={t('Models')}
      emptyLabel={t('Unlimited')}
      detailsTrigger={props.detailsTrigger}
    />
  )
}

export function EditableApiKeyGroupCell(props: {
  apiKey: ApiKey
  groupOptions: ApiKeyGroupOption[]
}) {
  const { t } = useTranslation()
  const { triggerRefresh } = useApiKeys()
  const mutation = useMutation({
    mutationFn: (group: string) =>
      updateApiKeyGroup(
        props.apiKey.id,
        getGroupUpdatePayload(props.apiKey, group)
      ),
    onSuccess: (result) => {
      if (result.success) {
        toast.success(t(SUCCESS_MESSAGES.API_KEY_UPDATED))
        triggerRefresh()
        return
      }

      toast.error(result.message || t(ERROR_MESSAGES.UPDATE_FAILED))
    },
    onError: () => {
      toast.error(t(ERROR_MESSAGES.UPDATE_FAILED))
    },
  })

  const options = ensureCurrentGroupOption(
    props.groupOptions,
    props.apiKey,
    t('User Group')
  )

  return (
    <ApiKeyGroupCombobox
      options={options}
      value={props.apiKey.group || ''}
      onValueChange={(group) => {
        if (group === (props.apiKey.group || '')) return
        mutation.mutate(group)
      }}
      placeholder={t('Select a group')}
      disabled={mutation.isPending || options.length === 0}
      compact
    />
  )
}

export function IpRestrictionsCell(props: ApiKeyRestrictionProps) {
  const { t } = useTranslation()
  const ips = (props.apiKey.allow_ips || '')
    .split('\n')
    .map((ip) => ip.trim())
    .filter(Boolean)

  return (
    <ApiKeyRestrictionCell
      items={ips}
      label={t('{{count}} IP(s)', { count: ips.length })}
      title={t('IP Restriction')}
      emptyLabel={t('No restriction')}
      detailsTrigger={props.detailsTrigger}
    />
  )
}

function ApiKeyRestrictionCell(props: {
  items: string[]
  label: string
  title: string
  emptyLabel: string
  detailsTrigger?: 'hover' | 'click'
}) {
  if (!props.items.length) {
    if (props.detailsTrigger === 'click') {
      return (
        <span className='inline-flex items-center gap-1.5 text-xs'>
          <span className='text-muted-foreground'>{props.title}</span>
          <span>{props.emptyLabel}</span>
        </span>
      )
    }
    return (
      <StatusBadge
        label={props.emptyLabel}
        variant='neutral'
        copyable={false}
        className='-ml-1.5'
      />
    )
  }

  const details = (
    <div className='max-h-[200px] space-y-1 overflow-y-auto text-xs'>
      {props.items.map((item) => (
        <div key={item} className='font-mono break-all'>
          {item}
        </div>
      ))}
    </div>
  )

  if (props.detailsTrigger === 'click') {
    return (
      <Popover>
        <PopoverTrigger
          render={
            <Button
              variant='ghost'
              size='sm'
              aria-label={`${props.title}: ${props.label}`}
              className='h-7 max-w-full justify-start px-0 text-xs font-normal underline decoration-dotted underline-offset-4'
            />
          }
        >
          {props.label}
        </PopoverTrigger>
        <PopoverContent align='start' className='max-w-[calc(100vw-2rem)]'>
          <PopoverTitle>{props.title}</PopoverTitle>
          {details}
        </PopoverContent>
      </Popover>
    )
  }

  return (
    <Tooltip>
      <TooltipTrigger render={<BadgeCell />}>
        <StatusBadge label={props.label} variant='neutral' copyable={false} />
      </TooltipTrigger>
      <TooltipContent side='top' className='max-w-xs'>
        {details}
      </TooltipContent>
    </Tooltip>
  )
}

/**
 * Concurrency / RPM of one key. stat is undefined for keys without activity;
 * loaded is false until the first response arrives.
 */
export function ApiKeyConcurrencyCell(props: {
  stat?: ApiKeyActivity
  loaded: boolean
}) {
  const { i18n } = useTranslation()
  if (!props.loaded) {
    return <span className='text-muted-foreground'>-</span>
  }
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const concurrency = props.stat?.concurrency ?? 0
  const rpm = props.stat?.rpm ?? 0
  return (
    <span
      className={cn(
        'font-mono text-sm tabular-nums',
        concurrency === 0 && rpm === 0 && 'text-muted-foreground'
      )}
    >
      {formatNumber(concurrency, locale)} / {formatNumber(rpm, locale)}
    </span>
  )
}
