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
import i18next from 'i18next'

import { getFreshAuthHeaders } from '@/lib/api'
import { getServerMessage } from '@/lib/server-error-message'

import type { ImageResponse } from './api'
import {
  isGeminiImageModel,
  STUDIO_IMAGE_ACCEPT,
  type makeImageRequest,
} from './parameters'

/** Submit once using the supplied relay key. Third-party responses and fetch
 * errors must not retain the request or reflect the key back into the UI. */
export async function submitWithImageKey(
  configuredURL: string,
  base: string,
  group: string,
  model: string,
  payload: ReturnType<typeof makeImageRequest>['body'],
  enteredKey: string,
  edit?: FormData
): Promise<ImageResponse> {
  if (window.isSecureContext === false) {
    throw new Error(i18next.t('Use HTTPS or localhost to enter an API key.'))
  }
  const key = enteredKey.trim()
  if (!/^[\x21-\x7e]{1,4096}$/.test(key) || key.includes(',')) {
    throw new Error(i18next.t('Enter a valid API key for this address.'))
  }
  const currentSite = base === window.location.origin
  let path: string
  let body: string | FormData
  const headers: Record<string, string> = {}
  if (!edit) headers['Content-Type'] = 'application/json'
  if (!isGeminiImageModel(model)) headers.Accept = STUDIO_IMAGE_ACCEPT
  if (currentSite) {
    path = isGeminiImageModel(model)
      ? `/v1beta/models/${encodeURIComponent(model)}:generateContent`
      : '/v1/images/generations'
    headers.Authorization = `Bearer ${key}`
    if (edit) path = '/v1/images/edits'
    body = edit ?? JSON.stringify(payload)
  } else {
    path = '/api/user/image-studio/key-generation'
    const session = await getFreshAuthHeaders()
    if (!session.Authorization) throw new Error(i18next.t('Session expired!'))
    headers.Authorization = session.Authorization
    headers['X-Image-Studio-API-Key'] = key
    if (edit) {
      edit.set('base_url', configuredURL)
      edit.set('group', group)
      body = edit
    } else {
      body = JSON.stringify({
        base_url: configuredURL,
        group,
        model,
        request: payload,
      })
    }
  }

  let response: Response
  try {
    response = await fetch(path, {
      method: 'POST',
      headers,
      body,
      credentials: 'omit',
      mode: 'same-origin',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
    })
  } catch {
    throw new Error(
      i18next.t(
        'The selected API address could not be reached. Check its connection and CORS settings.'
      )
    )
  }
  const data = await response.json().catch(() => null)
  if (!response.ok || data?.error || data?.success === false) {
    if (!currentSite && typeof data?.message_key === 'string') {
      const safeMessage = getServerMessage(data)
      if (safeMessage && !safeMessage.includes(key)) {
        throw new Error(safeMessage)
      }
    }
    throw new Error(
      i18next.t(
        'The image request failed (HTTP {{status}}). Check the selected address and its API key.',
        { status: response.status }
      )
    )
  }
  if (
    !data ||
    typeof data !== 'object' ||
    !('candidates' in data || 'promptFeedback' in data || 'data' in data)
  ) {
    throw new Error(
      i18next.t(
        'The selected API address did not return an image API response.'
      )
    )
  }
  return data
}
