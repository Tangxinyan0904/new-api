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
import { useMemo, useState } from 'react'

import { getUserModels } from '@/features/playground/api'
import { usePricingData } from '@/features/pricing/hooks/use-pricing-data'
import {
  normalizeApiBaseURL,
  useApiRequestURLs,
} from '@/hooks/use-api-request-urls'
import { useStatus } from '@/hooks/use-status'
import { getModuleAccessFromStatus } from '@/lib/nav-modules'
import { useAuthStore } from '@/stores/auth-store'

import { isGuideModelID, type ClientGuide } from './catalog'
import type { GuideEndpoint } from './guide-targets'

export type DirectoryFilters = {
  device: ClientGuide['device']
  category: ClientGuide['category'] | 'all'
  search: string
}

export function initialDirectoryFilters(
  device?: ClientGuide['device']
): DirectoryFilters {
  const mobile =
    /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
    (/Macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
  return {
    device: device ?? (mobile ? 'mobile' : 'desktop'),
    category: 'all',
    search: '',
  }
}

export type AgentGuideKeyScope = {
  group?: string
  model_limits_enabled?: boolean
  model_limits?: string
  auto_groups?: string[]
}
type CatalogModel = { model_name: string; supported_endpoint_types?: string[] }

export function guideModels(
  protocol: GuideEndpoint,
  clientId: string | undefined,
  catalog: CatalogModel[],
  allowed: readonly string[] | undefined,
  scope?: AgentGuideKeyScope
): string[] {
  const metadata = new Map(
    catalog.map((m) => [m.model_name, m.supported_endpoint_types])
  )
  const limited = scope?.model_limits_enabled
    ? new Set(
        (scope.model_limits ?? '')
          .split(',')
          .map((id) => id.trim())
          .filter(Boolean)
      )
    : null
  return [...new Set(allowed ?? metadata.keys())]
    .filter((id) => {
      if (!isGuideModelID(id) || (limited && !limited.has(id))) return false
      if (
        /(?:embedding|rerank|imagen|image-generation|gpt-image|banana|tts|transcrib|whisper|video|omni-moderation|gemini-.*-image)/i.test(
          id
        )
      ) {
        return false
      }
      const endpoints = metadata.get(id)
      if (endpoints?.length) {
        if (protocol !== 'openai') return endpoints.includes(protocol)
        return endpoints.includes(
          clientId === 'codex' ? 'openai-response' : 'openai'
        )
      }
      if (protocol === 'anthropic') return /claude/i.test(id)
      if (protocol === 'gemini') return /gemini/i.test(id)
      // Without protocol metadata, suggest only recognizable conversational models.
      return (
        clientId === 'codex' || protocol === 'openai-response'
          ? /gpt|codex|^o[1-9]/i
          : /gpt|codex|^o[1-9]|deepseek|qwen|kimi|grok|glm|mimo|minimax/i
      ).test(id)
    })
    .sort()
}

export function useGuideAddress() {
  const routes = useApiRequestURLs()
  const addresses = useMemo(
    () =>
      routes.addresses.map((item) => ({
        name: item.label,
        url: normalizeApiBaseURL(item.url) ?? window.location.origin,
      })),
    [routes.addresses]
  )
  const [selected, setBaseURL] = useState('')
  const baseURL =
    addresses.find((a) => a.url === selected)?.url ?? addresses[0].url
  return { addresses, baseURL, setBaseURL }
}

export type GuideAddress = ReturnType<typeof useGuideAddress>

export function useAgentGuideContext(
  protocol: GuideEndpoint,
  clientId?: string,
  scope?: AgentGuideKeyScope
) {
  const user = useAuthStore((s) => s.auth.user)
  const { status, loading: statusLoading } = useStatus()
  const access = getModuleAccessFromStatus(status, 'pricing')
  const canReadCatalog = Boolean(
    status && access.enabled && (!access.requireAuth || user)
  )
  const pricing = usePricingData(canReadCatalog)
  const groups =
    scope?.group === 'auto' && scope.auto_groups?.length
      ? [...new Set(scope.auto_groups)]
      : [scope ? scope.group || user?.group || 'default' : '']
  const permitted = useQuery({
    queryKey: ['agent-guide-models', user?.id, user?.group, groups],
    queryFn: async () =>
      (await Promise.all(groups.map((g) => getUserModels(g))))
        .flat()
        .map((m) => m.value),
    enabled: Boolean(user),
    staleTime: 60_000,
    meta: { errorToast: false },
  })
  const models = useMemo(
    () =>
      guideModels(
        protocol,
        clientId,
        canReadCatalog ? pricing.models : [],
        user ? (permitted.data ?? []) : undefined,
        scope
      ),
    [
      protocol,
      clientId,
      canReadCatalog,
      pricing.models,
      user,
      permitted.data,
      scope,
    ]
  )
  return {
    models,
    modelsLoading:
      statusLoading ||
      (canReadCatalog && pricing.isLoading) ||
      (Boolean(user) && permitted.isLoading),
    isSignedIn: Boolean(user),
  }
}
