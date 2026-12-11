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
import type { StudioImage } from './api'

const MAX_IMAGE_BYTES = 64 * 1024 * 1024
const imageExtensions: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/webp': 'webp',
  'image/gif': 'gif',
}

// Providers can return octet-stream, a signed extensionless URL, or base64
// whose declared format differs from the requested output format.
function rasterType(header: Uint8Array): string {
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => header[i] === v)) {
    return 'image/png'
  }
  if (header[0] === 255 && header[1] === 216 && header[2] === 255) {
    return 'image/jpeg'
  }
  const tag = String.fromCharCode(...header)
  if (tag.startsWith('GIF87a') || tag.startsWith('GIF89a')) return 'image/gif'
  if (tag.startsWith('RIFF') && tag.slice(8, 12) === 'WEBP') return 'image/webp'
  throw new Error('Failed to load image')
}

export async function readStudioImageBlob(
  image: StudioImage,
  signal?: AbortSignal
): Promise<Blob> {
  signal?.throwIfAborted()
  const prefix = /^data:image\/(png|jpeg|gif|webp);base64,/i.exec(image.src)
  if (prefix) {
    const payload = image.src.slice(prefix[0].length)
    if (payload.length > 4 * Math.ceil(MAX_IMAGE_BYTES / 3)) {
      throw new Error('Failed to load image')
    }
    const binary = atob(payload)
    if (binary.length > MAX_IMAGE_BYTES) throw new Error('Failed to load image')
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return new Blob([bytes], { type: rasterType(bytes.subarray(0, 12)) })
  }

  const url = new URL(image.src)
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password
  ) {
    throw new Error('Failed to load image')
  }
  const timeout = AbortSignal.timeout(60_000)
  const response = await fetch(url.href, {
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    mode: 'cors',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
  if (
    !response.ok ||
    !response.body ||
    Number(response.headers.get('Content-Length')) > MAX_IMAGE_BYTES
  ) {
    await response.body?.cancel()
    throw new Error('Failed to load image')
  }
  let size = 0
  const limited = response.body.pipeThrough(
    new TransformStream({
      transform(chunk: Uint8Array, controller) {
        size += chunk.byteLength
        if (size > MAX_IMAGE_BYTES) throw new Error('Failed to load image')
        controller.enqueue(chunk)
      },
    })
  )
  const file = await new Response(limited).blob()
  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer())
  return file.slice(0, file.size, rasterType(header))
}

export function downloadStudioImage(blob: Blob, id: string): void {
  if (!Object.hasOwn(imageExtensions, blob.type)) {
    throw new Error('Download failed')
  }
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  try {
    link.href = url
    link.download = `image-${id}.${imageExtensions[blob.type]}`
    document.body.append(link)
    link.click()
  } finally {
    link.remove()
    // Some browsers resolve a download after click() returns.
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
  }
}
