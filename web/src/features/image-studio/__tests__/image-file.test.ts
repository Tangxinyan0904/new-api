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
import { afterEach, expect, it, vi } from 'vitest'

import { downloadStudioImage, readStudioImageBlob } from '../image-file'

const gif = 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
const remoteURL = 'https://gallery.example.test/image.png?signature=test'
const asImage = (src: string) => ({ id: 'result-1', extension: '', src })

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('preserves the inline image bytes and uses their actual type', async () => {
  const request = vi.fn()
  vi.stubGlobal('fetch', request)
  const file = await readStudioImageBlob(
    asImage(`data:image/png;base64,${gif}`)
  )
  expect(file.type).toBe('image/gif')
  expect(new Uint8Array(await file.arrayBuffer())).toEqual(
    Uint8Array.from(atob(gif), (char) => char.charCodeAt(0))
  )
  expect(request).not.toHaveBeenCalled()
})

it('downloads a signed URL without forwarding credentials and ignores its filename', async () => {
  const bytes = Uint8Array.from(atob(gif), (char) => char.charCodeAt(0))
  const request = vi.fn().mockResolvedValue(
    new Response(bytes, {
      headers: { 'Content-Type': 'application/octet-stream' },
    })
  )
  vi.stubGlobal('fetch', request)
  const file = await readStudioImageBlob(asImage(remoteURL))
  expect(file.type).toBe('image/gif')
  expect(new Uint8Array(await file.arrayBuffer())).toEqual(bytes)
  expect(request).toHaveBeenCalledWith(
    remoteURL,
    expect.objectContaining({
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      mode: 'cors',
    })
  )
})

it('refuses non-image responses and non-HTTP sources', async () => {
  const request = vi.fn().mockResolvedValue(
    new Response('<html>Access denied</html>', {
      headers: { 'Content-Type': 'image/png' },
    })
  )
  vi.stubGlobal('fetch', request)
  await expect(readStudioImageBlob(asImage('javascript:0'))).rejects.toThrow()
  await expect(
    readStudioImageBlob(asImage('https://a:b@example.test/file'))
  ).rejects.toThrow()
  expect(request).not.toHaveBeenCalled()
  await expect(readStudioImageBlob(asImage(remoteURL))).rejects.toThrow()
  await expect(
    readStudioImageBlob(asImage('data:image/svg+xml;base64,PHN2Zy8+'))
  ).rejects.toThrow()
})

it('cancels a response exceeding the file limit before reading its body', async () => {
  const cancel = vi.fn()
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      new Response(new ReadableStream({ cancel }), {
        headers: { 'Content-Length': String(64 * 1024 * 1024 + 1) },
      })
    )
  )
  await expect(readStudioImageBlob(asImage(remoteURL))).rejects.toThrow()
  expect(cancel).toHaveBeenCalledOnce()
})

it('enforces the size limit when the server understates the download length', async () => {
  const chunk = new Uint8Array(64 * 1024 * 1024 + 1)
  chunk.set([0xff, 0xd8, 0xff])
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(chunk)
      controller.close()
    },
  })
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValue(
        new Response(body, { headers: { 'Content-Length': '1' } })
      )
  )
  await expect(readStudioImageBlob(asImage(remoteURL))).rejects.toThrow()
})

it('honors cancellation before starting an external download', async () => {
  const request = vi.fn()
  vi.stubGlobal('fetch', request)
  const abort = new AbortController()
  abort.abort()
  await expect(
    readStudioImageBlob(asImage(remoteURL), abort.signal)
  ).rejects.toMatchObject({ name: 'AbortError' })
  expect(request).not.toHaveBeenCalled()
})

it('saves the blob as an image file without opening another page and releases its URL', async () => {
  vi.useFakeTimers()
  const file = new Blob(['a'], { type: 'image/jpeg' })
  const createObjectURL = vi.fn(() => 'blob:studio-image')
  const revokeObjectURL = vi.fn()
  vi.stubGlobal(
    'URL',
    Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL })
  )
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, 'click')
    .mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.href).toBe('blob:studio-image')
      expect(this.download).toBe('image-result-1.jpeg')
      expect(this.target).toBe('')
      expect(this.isConnected).toBe(true)
    })
  downloadStudioImage(file, 'result-1')
  expect(click).toHaveBeenCalledOnce()
  expect(createObjectURL).toHaveBeenCalledWith(file)
  expect(document.querySelector('a[download]')).toBeNull()
  await vi.runAllTimersAsync()
  expect(revokeObjectURL).toHaveBeenCalledWith('blob:studio-image')
})
