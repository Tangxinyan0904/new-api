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
type ImageParameter = {
  key: string
  label: string
  choices: readonly string[]
}

const commonRatios = [
  '1:1',
  '2:3',
  '3:2',
  '3:4',
  '4:3',
  '4:5',
  '5:4',
  '9:16',
  '16:9',
  '21:9',
]
const extendedRatios = [...commonRatios, '1:4', '4:1', '1:8', '8:1']
const commonSizes = ['1024x1024', '1536x1024', '1024x1536']
const counts = Array.from({ length: 10 }, (_, i) => String(i + 1))

// A gateway response preference; this is never part of the model's paid request.
export const STUDIO_IMAGE_ACCEPT = 'application/json; studio-images=inline'

export const isGeminiImageModel = (model: string) =>
  /gemini|banana/i.test(model)

// Capabilities follow the model family. An unset field is left to the provider.
export function imageParameters(
  model: string,
  values: Record<string, string>
): ImageParameter[] {
  if (!model) return []
  if (isGeminiImageModel(model)) {
    const flash =
      /3\.1[-_. ]flash[-_. ]image|banana[-_. ]?2(?![.\d]|[-_ ]?lite)/i.test(
        model
      )
    const newest = /banana[-_. ]?2\.1/i.test(model)
    const pro = /3[-_. ]pro[-_. ]image|banana[-_. ]?pro/i.test(model)
    const fields: ImageParameter[] = [
      {
        key: 'aspectRatio',
        label: 'Aspect ratio',
        choices: flash || newest ? extendedRatios : commonRatios,
      },
    ]
    if (flash || pro || newest) {
      fields.push({
        key: 'imageSize',
        label: 'Output resolution',
        choices: flash ? ['512', '1K', '2K', '4K'] : ['1K', '2K', '4K'],
      })
    }
    return fields
  }
  const dalle3 = /(?:^|\/)dall-e-3$/i.test(model)
  const dalle2 = /(?:^|\/)dall-e(?:-2)?$/i.test(model)
  if (dalle3) {
    return [
      {
        key: 'size',
        label: 'Image dimensions',
        choices: ['1024x1024', '1792x1024', '1024x1792'],
      },
      { key: 'quality', label: 'Image quality', choices: ['standard', 'hd'] },
      { key: 'style', label: 'Image style', choices: ['natural', 'vivid'] },
    ]
  }
  if (dalle2) {
    return [
      {
        key: 'size',
        label: 'Image dimensions',
        choices: ['256x256', '512x512', '1024x1024'],
      },
      { key: 'n', label: 'Number of images to generate', choices: counts },
    ]
  }
  const customSize = /gpt-image-2(?:\b|$)/i.test(model)
  const advanced = /gpt-image-2\.[56]-(sunburst|flare)/i.test(model)
  const fields: ImageParameter[] = [
    {
      key: 'size',
      label: 'Image dimensions',
      choices: customSize
        ? [
            ...commonSizes,
            '2048x2048',
            '2048x1152',
            '3840x2160',
            '2160x3840',
            'custom',
          ]
        : commonSizes,
    },
    { key: 'n', label: 'Number of images to generate', choices: counts },
    {
      key: 'quality',
      label: 'Image quality',
      choices: advanced
        ? ['low', 'medium', 'high', 'xhigh', 'max']
        : ['low', 'medium', 'high'],
    },
    {
      key: 'output_format',
      label: 'File format',
      choices: ['png', 'jpeg', 'webp'],
    },
    {
      key: 'background',
      label: 'Image background',
      choices:
        values.output_format === 'jpeg'
          ? ['opaque']
          : ['opaque', 'transparent'],
    },
    { key: 'moderation', label: 'Moderation', choices: ['auto', 'low'] },
  ]
  if (/gpt-image-2\.6-(sunburst|flare)/i.test(model)) {
    fields.push({
      key: 'complexity',
      label: 'Image complexity',
      choices: ['low', 'medium', 'high'],
    })
  }
  return fields
}

export function validCustomSize(size: string): boolean {
  if (!/^\d{1,4}x\d{1,4}$/.test(size)) return false
  const [w, h] = size.split('x').map(Number)
  return (
    w % 16 === 0 &&
    h % 16 === 0 &&
    Math.max(w, h) <= 3840 &&
    Math.max(w, h) <= 3 * Math.min(w, h) &&
    w * h >= 655360 &&
    w * h <= 8294400
  )
}

export function supportsCompression(format?: string): boolean {
  return format === 'jpeg' || format === 'webp'
}

export function validCompression(value?: string): boolean {
  return !value || (/^\d{1,3}$/.test(value) && Number(value) <= 100)
}

export function makeImageRequest(
  group: string,
  model: string,
  prompt: string,
  values: Record<string, string>
) {
  const params: Record<string, string | number> = {}
  for (const field of imageParameters(model, values)) {
    const value = values[field.key]
    if (!value || !field.choices.includes(value)) continue
    if (field.key === 'size' && value === 'custom') {
      if (!validCustomSize(values.customSize ?? '')) {
        throw new Error('Invalid image dimensions.')
      }
      params.size = values.customSize
    } else {
      params[field.key] = field.key === 'n' ? Number(value) : value
    }
  }
  const query = new URLSearchParams({ group })
  if (isGeminiImageModel(model)) {
    return {
      path: `/pg/models/${encodeURIComponent(model)}:generateContent?${query}`,
      body: {
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          responseModalities: ['TEXT', 'IMAGE'],
          imageConfig: params,
        },
      },
    }
  }
  if (supportsCompression(values.output_format) && values.compression?.trim()) {
    if (!validCompression(values.compression)) {
      throw new Error('Invalid image compression.')
    }
    params.output_compression = Number(values.compression)
  }
  return {
    path: `/pg/images/generations?${query}`,
    body: { model, prompt, ...params },
  }
}
