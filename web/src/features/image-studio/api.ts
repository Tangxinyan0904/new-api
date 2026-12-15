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

import type { PricingModel } from '@/features/pricing/types'
import { api } from '@/lib/api'
import {
  createServerError,
  getServerErrorStatus,
  requireServerSuccess,
} from '@/lib/server-error-message'
import { sha256Hex } from '@/lib/sha256'

import { submitWithImageKey } from './key-generation'
import {
  isGeminiImageModel,
  makeImageRequest,
  STUDIO_IMAGE_ACCEPT,
} from './parameters'
import { normalizeStudioBaseURL } from './request-url'

export async function getImageStudioPricing(group: string, model: string) {
  const response = await api.get<{
    success: boolean
    message?: string
    data: { model: PricingModel; group_ratio: number }
  }>('/api/user/image-studio/price', { params: { group, model } })
  return requireServerSuccess(response.data).data
}

export interface StudioImage {
  id: string
  src: string
  extension: string
}

interface OpenAIImage {
  b64_json?: string
  url?: string
}

export interface ImageResponse {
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

// Only failures detected before a paid generation POST may offer a safe
// switch to the current site. A network failure after submission is ambiguous.
export class StudioRouteCompatibilityError extends Error {}

async function checkStudioRoute(
  base: string,
  probe: string,
  confirmation: string
) {
  let response: Response
  try {
    response = await fetch(`${base}/pg/image-studio/capabilities`, {
      method: 'GET',
      headers: { 'X-Image-Studio-Probe': probe },
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    })
  } catch {
    throw new StudioRouteCompatibilityError(
      i18next.t(
        'The selected API address could not be reached. Check its connection and CORS settings.'
      )
    )
  }
  if (!response.ok && response.status !== 404 && response.status !== 405) {
    throw new StudioRouteCompatibilityError(
      i18next.t(
        'The selected API address is unavailable (HTTP {{status}}). Check the gateway or try again later.',
        { status: response.status }
      )
    )
  }
  const capability = response.ok
    ? await response.json().catch(() => null)
    : null
  if (
    capability?.success !== true ||
    capability?.data?.protocol !== 'image-studio-route-v1'
  ) {
    throw new StudioRouteCompatibilityError(
      i18next.t(
        'This API address does not support Image Studio routing. Update the destination node and forward its /pg routes.'
      )
    )
  }
  if (capability.data.confirmation !== confirmation) {
    throw new StudioRouteCompatibilityError(
      i18next.t(
        'This API address cannot verify this site’s image request. Check that both nodes share the main database and session secret.'
      )
    )
  }
}

export async function generateImages(
  group: string,
  model: string,
  prompt: string,
  values: Record<string, string>,
  baseURL = window.location.origin,
  imageKey?: string,
  references: File[] = []
) {
  const request = makeImageRequest(
    group,
    model,
    prompt,
    values,
    references.length
  )
  const base = normalizeStudioBaseURL(baseURL)
  if (!base) throw createServerError({ message_key: 'Invalid parameters' })
  let edit: FormData | undefined
  if (references.length) {
    edit = new FormData()
    for (const [key, value] of Object.entries(request.body)) {
      edit.append(key, String(value))
    }
    for (const [index, file] of references.entries()) {
      edit.append(
        'image[]',
        file,
        `reference-${index + 1}.${file.type.split('/')[1]}`
      )
    }
  }
  if (imageKey !== undefined) {
    const data = await submitWithImageKey(
      baseURL,
      base,
      group,
      model,
      request.body,
      imageKey,
      edit
    )
    return readGeneratedImages(data, model, values.output_format)
  }
  if (base === window.location.origin) {
    const { data } = await api.post<ImageResponse>(
      request.path,
      edit ?? request.body,
      {
        headers: isGeminiImageModel(model)
          ? undefined
          : { Accept: STUDIO_IMAGE_ACCEPT },
        singleUseAuthorization: true,
        timeout: 0,
      }
    )
    return readGeneratedImages(data, model, values.output_format)
  }

  // Keep the user's dashboard bearer on this origin. The other node can redeem
  // the ticket once, for this payload, group and image generation route only.
  // Freeze the generated multipart boundary and exact bytes before signing.
  // Re-serializing FormData at fetch time would invalidate the one-use grant.
  const multipart = edit ? new Response(edit) : undefined
  const contentType = multipart?.headers.get('content-type')
  if (multipart && !contentType?.startsWith('multipart/form-data; boundary=')) {
    throw createServerError({ message_key: 'Invalid parameters' })
  }
  const body = multipart
    ? await multipart.arrayBuffer()
    : JSON.stringify(request.body)
  const hash = await sha256Hex(body)
  if (!hash) {
    throw new StudioRouteCompatibilityError(
      i18next.t('Use HTTPS to select a different API address.')
    )
  }
  let issued:
    | { ticket?: string; probe?: string; confirmation?: string }
    | undefined
  try {
    const grant = await api.post<{ success: boolean; data?: typeof issued }>(
      '/api/user/image-studio/route-ticket',
      {
        base_url: baseURL,
        path: request.path.split('?')[0],
        group,
        body_sha256: hash,
      },
      { singleUseAuthorization: true }
    )
    issued = requireServerSuccess(grant.data)?.data
  } catch (error) {
    const status = getServerErrorStatus(error)
    if (status !== 404 && status !== 405) throw error
  }
  if (!issued?.ticket || !issued.probe || !issued.confirmation) {
    throw new StudioRouteCompatibilityError(
      i18next.t(
        'This site could not prepare the image route. Refresh the page and check that this site is up to date.'
      )
    )
  }
  await checkStudioRoute(base, issued.probe, issued.confirmation)
  let response: Response
  try {
    response = await fetch(base + request.path, {
      method: 'POST',
      headers: {
        'Content-Type': contentType ?? 'application/json',
        'X-Image-Studio-Ticket': issued.ticket,
        ...(!isGeminiImageModel(model) && { Accept: STUDIO_IMAGE_ACCEPT }),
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
  if (!response.ok) {
    const message = i18next.t(
      'The selected API address is unavailable (HTTP {{status}}). Check the gateway or try again later.',
      { status: response.status }
    )
    throw createServerError(data, message)
  }
  if (!data || typeof data !== 'object') {
    throw new Error(
      i18next.t(
        'The selected API address did not return an image API response.'
      )
    )
  }
  if (data.error || data.success === false) {
    throw createServerError(data)
  }
  if (!('candidates' in data || 'promptFeedback' in data || 'data' in data)) {
    throw new Error(
      i18next.t(
        'The selected API address did not return an image API response.'
      )
    )
  }
  return readGeneratedImages(data, model, values.output_format)
}
