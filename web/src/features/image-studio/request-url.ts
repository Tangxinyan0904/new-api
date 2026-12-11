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
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { useApiInfo } from '@/features/dashboard/hooks/use-status-data'
import { useStatus } from '@/hooks/use-status'

/** A configured API root may include a reverse-proxy prefix and a trailing /v1. */
export function normalizeStudioBaseURL(
  raw: string,
  currentOrigin = window.location.origin
): string | null {
  const value = raw.trim()
  const authority = /^https?:\/\/([^/]+)/i.exec(value)?.[1]
  if (!authority || authority.includes('@') || /[\\?#\s]/.test(value)) {
    return null
  }
  if (/\/(?:\.|%2e){1,2}(?:\/|$)|%2f|%5c/i.test(value)) return null
  try {
    const url = new URL(value)
    const path = url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '')
    const base = url.origin + path
    if (url.protocol !== 'https:' && base !== currentOrigin) return null
    return base
  } catch {
    return null
  }
}

export function useStudioRequestURLs() {
  const { t } = useTranslation()
  const { items } = useApiInfo()
  const { status, loading } = useStatus()
  const serverAddress = status?.server_address
  const addresses = useMemo(() => {
    const origin = window.location.origin
    const options = new Map<string, { url: string; label: string }>()
    const configured =
      Array.isArray(items) && items.length
        ? items
        : [
            {
              url: serverAddress,
              route: t('Default API address'),
              description: '',
            },
          ]
    for (const item of configured) {
      if (typeof item?.url !== 'string') continue
      const url = item.url.trim()
      const base = normalizeStudioBaseURL(url, origin)
      if (!base || options.has(base)) continue
      options.set(base, { url, label: item.route || item.description || '' })
    }
    const current = options.get(origin) ?? {
      url: origin,
      label: t('Current domain'),
    }
    options.delete(origin)
    return [current, ...options.values()]
  }, [items, serverAddress, t])
  return { addresses, loading }
}
