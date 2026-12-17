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
import { useQuery } from '@tanstack/react-query'
import { LoaderCircle, RefreshCw, Signal } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { CopyButton } from '@/components/copy-button'
import { StatusBadge } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import {
  getLatencyColorClass,
  testUrlLatency,
} from '@/features/dashboard/lib/api-info'
import { normalizeApiBaseURL } from '@/hooks/use-api-request-urls'
import { useStatus } from '@/hooks/use-status'
import { toIntlLocale } from '@/i18n/languages'
import { getBgColorClass } from '@/lib/colors'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

type ApiInfoAddress = {
  url: string
  route?: string
  description?: string
  color?: string
}

function appendApiV1Path(url: string): string {
  const trimmed = url.trim()
  if (!trimmed) return trimmed

  const withoutTrailingSlash = trimmed.replace(/\/+$/, '')
  if (withoutTrailingSlash.endsWith('/v1')) {
    return withoutTrailingSlash
  }

  return `${withoutTrailingSlash}/v1`
}

function isApiInfoAddress(value: unknown): value is ApiInfoAddress {
  if (typeof value !== 'object' || value === null) {
    return false
  }

  const candidate = value as Record<string, unknown>
  return typeof candidate.url === 'string' && candidate.url.trim().length > 0
}

function getApiInfoAddresses(value: unknown): ApiInfoAddress[] {
  if (!Array.isArray(value)) {
    return []
  }

  return value.filter(isApiInfoAddress)
}

function NodeLatency(props: { url: string; title: string }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const probe = useQuery({
    queryKey: ['api-node-latency', props.url],
    queryFn: () => testUrlLatency(props.url),
    // One short, shared probe per node for this page session. Re-test on click.
    staleTime: Infinity,
    gcTime: Infinity,
    networkMode: 'always',
    retry: false,
    meta: { errorToast: false },
  })
  const latency = probe.data?.latency
  let label = t('Retry')
  let icon = RefreshCw
  let color = 'text-muted-foreground'
  if (probe.isFetching) {
    label = t('Testing...')
    icon = LoaderCircle
  } else if (latency != null) {
    label = t('{{value}} ms', { value: formatNumber(latency, locale) })
    icon = Signal
    color = getLatencyColorClass(latency)
  }
  return (
    <Button
      variant='ghost'
      size='xs'
      type='button'
      title={t('Test Latency')}
      aria-label={`${t('Test Latency')} · ${props.title} · ${label}`}
      aria-busy={probe.isFetching}
      disabled={probe.isFetching}
      onClick={() => void probe.refetch()}
      className='ms-auto h-7 max-w-[48%] shrink-0 rounded-full px-0 sm:ms-2'
    >
      <StatusBadge
        copyable={false}
        title={t('Test Latency')}
        icon={icon}
        label={label}
        className={cn(
          'h-7 gap-1.5 bg-current/5 px-2.5 text-xs font-semibold tabular-nums',
          color,
          probe.isFetching && 'motion-safe:[&_svg]:animate-spin'
        )}
      />
    </Button>
  )
}

export function ApiKeysApiAddresses() {
  const { t } = useTranslation()
  const { status, loading } = useStatus()
  const enabled = status ? status.api_info_enabled !== false : false
  const apiInfoAddresses = enabled ? getApiInfoAddresses(status?.api_info) : []

  if (loading || apiInfoAddresses.length === 0) {
    return null
  }

  return (
    <section
      data-slot='api-key-addresses'
      aria-label={t('API Addresses')}
      className='border-border/70 bg-muted/20 @container/addresses max-h-72 shrink-0 overflow-y-auto rounded-lg border p-3 sm:max-h-[max(8rem,26svh)]'
    >
      <div className='mb-2 text-sm font-medium'>{t('API Addresses')}</div>
      <div className='grid grid-cols-1 gap-2 @min-[60rem]/addresses:grid-cols-2'>
        {apiInfoAddresses.map((item) => {
          const title = item.route || item.description || t('API URL')
          const v1Url = appendApiV1Path(item.url)
          const node = normalizeApiBaseURL(item.url)

          return (
            <div
              key={`${item.url}-${title}`}
              className='border-border/70 bg-background flex flex-col gap-2 rounded-md border px-3 py-2 sm:flex-row sm:items-center sm:justify-start sm:gap-3'
            >
              <div className='flex shrink-0 flex-wrap items-center gap-2'>
                <CopyButton
                  value={item.url}
                  variant='apiKeyAction'
                  size='sm'
                  iconClassName='size-3.5'
                  tooltip={t('Copy URL')}
                  aria-label={t('Copy URL')}
                >
                  {t('Copy')}
                </CopyButton>
                <CopyButton
                  value={v1Url}
                  variant='apiKeyAction'
                  size='sm'
                  iconClassName='size-3.5'
                  tooltip={t('Copy with /v1')}
                  aria-label={t('Copy with /v1')}
                >
                  {t('Copy with /v1')}
                </CopyButton>
              </div>

              <div className='flex min-w-0 flex-1 items-center gap-2'>
                <span
                  className={cn(
                    'size-2 shrink-0 rounded-full',
                    getBgColorClass(item.color)
                  )}
                  aria-hidden='true'
                />
                <div className='min-w-0'>
                  <div className='truncate text-sm font-medium' title={title}>
                    {title}
                  </div>
                  <div
                    className='text-muted-foreground truncate font-mono text-xs'
                    title={item.url}
                  >
                    {item.url}
                  </div>
                </div>
                {node && <NodeLatency url={node} title={title} />}
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}
