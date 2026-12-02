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
import { nanoid } from 'nanoid'

import { api } from '@/lib/api'

import { isGeminiImageModel, makeImageRequest } from './parameters'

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
  values: Record<string, string>
) {
  const request = makeImageRequest(group, model, prompt, values)
  const { data } = await api.post<ImageResponse>(request.path, request.body, {
    singleUseAuthorization: true,
    timeout: 0,
  })
  return readGeneratedImages(data, model, values.output_format)
}
