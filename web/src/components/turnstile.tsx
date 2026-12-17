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
import { useEffect, useEffectEvent, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { Alert, AlertDescription } from '@/components/ui/alert'

declare global {
  interface Window {
    turnstile?: {
      render: (
        element: HTMLElement,
        options: Record<string, unknown>
      ) => string | undefined
      remove: (widgetId: string) => void
    }
  }
}

interface TurnstileProps {
  siteKey: string
  onVerify: (token: string) => void
  onExpire?: () => void
  className?: string
}

export function Turnstile({
  siteKey,
  onVerify,
  onExpire,
  className,
}: TurnstileProps) {
  const { t } = useTranslation()
  const ref = useRef<HTMLDivElement | null>(null)
  const verify = useEffectEvent(onVerify)
  const expire = useEffectEvent(() => onExpire?.())

  useEffect(() => {
    if (!siteKey) return
    let active = true
    let widgetId: string | undefined
    const invalidate = () => {
      if (active) expire()
    }
    const render = () => {
      if (!active || !ref.current || !window.turnstile) return
      try {
        widgetId = window.turnstile.render(ref.current, {
          sitekey: siteKey,
          callback: (token: string) => {
            if (active) verify(token)
          },
          'error-callback': invalidate,
          'expired-callback': invalidate,
        })
      } catch {
        invalidate()
      }
    }

    let script = document.querySelector<HTMLScriptElement>(
      'script#cf-turnstile'
    )
    if (window.turnstile) {
      render()
    } else {
      // A previous form may have started loading the shared script.
      if (!script) {
        script = document.createElement('script')
        script.id = 'cf-turnstile'
        script.src =
          'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
        script.async = true
        script.defer = true
        // Keep successful loads shared. A failed script cannot fire load on a later mount.
        script.addEventListener('error', () => script?.remove(), { once: true })
      }
      script.addEventListener('load', render, { once: true })
      script.addEventListener('error', invalidate, { once: true })
      if (!script.isConnected) document.head.appendChild(script)
    }
    return () => {
      active = false
      script?.removeEventListener('load', render)
      script?.removeEventListener('error', invalidate)
      if (widgetId) window.turnstile?.remove(widgetId)
    }
  }, [siteKey])

  if (!siteKey) {
    return (
      <Alert variant='destructive'>
        <AlertDescription>
          {t('Turnstile is enabled but site key is empty.')}
        </AlertDescription>
      </Alert>
    )
  }

  return <div ref={ref} className={className} />
}
