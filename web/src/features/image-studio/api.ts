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
import { nanoid } from 'nanoid'

import { api } from '@/lib/api'
import {
  createServerError,
  requireServerSuccess,
} from '@/lib/server-error-message'
import { sha256Hex } from '@/lib/sha256'

import { isGeminiImageModel, makeImageRequest } from './parameters'
import { normalizeStudioBaseURL } from './request-url'

export interface StudioImage {
  id: string
  src: string
  extension: string
}

interface OpenAIImage {
  b64_json?: string
  url?: string
}

interface ImageResponse {
  data?: OpenAIImage | (OpenAIImage | null)[]
  candidates?: {
    content?: {
      parts?: {
        inlineData?: InlineImage
        inline_data?: InlineImage
        thought?: boolean
        text?: string
      }[]
    }
    finishReason?: string
  }[]
  promptFeedback?: { blockReason?: string }
}
interface InlineImage {
  data?: string
  mimeType?: string
  mime_type?: string
}
const rasterMime: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/webp': 'webp',
  'image/gif': 'gif',
}

export function readGeneratedImages(
  body: ImageResponse,
  model: string,
  format = 'png'
): StudioImage[] {
  if (isGeminiImageModel(model)) {
    return (body.candidates ?? []).flatMap((candidate) =>
      (candidate.content?.parts ?? []).flatMap((part) => {
        const inline = part.inlineData ?? part.inline_data
        const mime = inline?.mimeType ?? inline?.mime_type ?? ''
        if (part.thought || !inline?.data || !Object.hasOwn(rasterMime, mime)) {
          return []
        }
        return [
          {
            id: nanoid(),
            src: `data:${mime};base64,${inline.data}`,
            extension: rasterMime[mime],
          },
        ]
      })
    )
  }
  const images: StudioImage[] = []
  const items = Array.isArray(body.data) ? body.data : [body.data]
  for (const item of items) {
    if (item?.b64_json) {
      const extension = format === 'jpeg' || format === 'webp' ? format : 'png'
      images.push({
        id: nanoid(),
        src: `data:image/${extension};base64,${item.b64_json}`,
        extension,
      })
    } else if (item?.url) {
      const embedded = /^data:image\/(png|jpeg|webp|gif);base64,/i.exec(
        item.url
      )
      if (embedded || /^https?:\/\//i.test(item.url)) {
        images.push({
          id: nanoid(),
          src: item.url,
          extension: embedded?.[1].toLowerCase() ?? '',
        })
      }
    }
  }
  return images
}

export async function generateImages(
  group: string,
  model: string,
  prompt: string,
  values: Record<string, string>,
  baseURL = window.location.origin
) {
  const request = makeImageRequest(group, model, prompt, values)
  const base = normalizeStudioBaseURL(baseURL)
  if (!base) throw createServerError({ message_key: 'Invalid parameters' })
  if (base === window.location.origin) {
    const { data } = await api.post<ImageResponse>(request.path, request.body, {
      singleUseAuthorization: true,
      timeout: 0,
    })
    return readGeneratedImages(data, model, values.output_format)
  }

  // Keep the user's dashboard bearer on this origin. The other node can redeem
  // the ticket once, for this payload, group and image generation route only.
  const body = JSON.stringify(request.body)
  const hash = await sha256Hex(body)
  if (!hash)
    {throw new Error(i18next.t('Use HTTPS to select a different API address.'))}
  const grant = await api.post<{ success: boolean; data?: { ticket: string } }>(
    '/api/user/image-studio/route-ticket',
    {
      base_url: baseURL,
      path: request.path.split('?')[0],
      group,
      body_sha256: hash,
    },
    { singleUseAuthorization: true }
  )
  const ticket = requireServerSuccess(grant.data).data?.ticket
  if (!ticket)
    {throw new Error(
      i18next.t(
        'The selected API address did not return an image API response.'
      )
    )}
  let response: Response
  try {
    response = await fetch(base + request.path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Image-Studio-Ticket': ticket,
      },
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      body,
    })
  } catch {
    throw new Error(
      i18next.t(
        'The selected API address could not be reached. Check its connection and CORS settings.'
      )
    )
  }
  const data = await response.json().catch(() => null)
  if (!data || typeof data !== 'object')
    {throw new Error(
      i18next.t(
        'The selected API address did not return an image API response.'
      )
    )}
  if (!response.ok || data.error || data.success === false)
    {throw createServerError(data, `HTTP ${response.status}`)}
  if (!('candidates' in data || 'promptFeedback' in data || 'data' in data)) {
    throw new Error(
      i18next.t(
        'The selected API address did not return an image API response.'
      )
    )
  }
  return readGeneratedImages(data, model, values.output_format)
}
