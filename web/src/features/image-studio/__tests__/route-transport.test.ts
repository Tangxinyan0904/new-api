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
import { File as NodeFile } from 'node:buffer'
import { createHash, webcrypto } from 'node:crypto'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import { generateImages, StudioRouteCompatibilityError } from '../api'

vi.mock('@/lib/api', () => ({ api: { post: vi.fn() } }))
vi.mock('i18next', () => ({
  default: {
    t: (key: string, vars?: { status: number }) =>
      key.replace('{{status}}', String(vars?.status ?? '')),
  },
}))

const remote = 'https://region.example.test/gateway/v1/'
const local = () => window.location.origin
const group = '生图 A'
const grant = {
  ticket: 'one-time-fixture',
  probe: 'lookup-fixture',
  confirmation: 'paired-fixture',
}
function compatible() {
  return Response.json({
    success: true,
    data: {
      protocol: 'image-studio-route-v1',
      confirmation: grant.confirmation,
    },
  })
}
function remoteGeneration() {
  return generateImages(
    group,
    'gpt-image-2',
    'private image prompt',
    {},
    remote
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('fetch', vi.fn())
})
afterEach(() => vi.unstubAllGlobals())

it('signs the exact multipart bytes sent for a cross-origin edit', async () => {
  // jsdom supplies the DOM, but Response uses Node's native FormData brand.
  const native = await new Response('', {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  }).formData()
  vi.stubGlobal('FormData', native.constructor)
  vi.stubGlobal('File', NodeFile)
  vi.mocked(api.post).mockResolvedValue({
    data: { success: true, data: grant },
  })
  vi.mocked(fetch)
    .mockResolvedValueOnce(compatible())
    .mockResolvedValueOnce(Response.json({ data: [{ b64_json: 'eA==' }] }))
  const reference = new File(['pixel bytes'], 'private.png', {
    type: 'image/png',
  })
  const imgs = await generateImages(
    group,
    'seedream-5.5',
    'sky',
    { size: '1.5K', watermark: 'false' },
    remote,
    undefined,
    [reference]
  )
  expect(imgs).toHaveLength(1)
  const [target, options] = vi.mocked(fetch).mock.calls[1]
  expect(target).toContain('/pg/images/edits?group=')
  const multipart = Buffer.from(options?.body as ArrayBuffer)
  expect(multipart.toString()).toContain('name="image[]"')
  expect(multipart.toString()).toContain('pixel bytes')
  expect(multipart.toString()).not.toContain('private.png')
  expect(options?.headers).toMatchObject({
    'Content-Type': expect.stringContaining('multipart/form-data; boundary='),
    'X-Image-Studio-Ticket': grant.ticket,
  })
  expect(options?.headers).not.toHaveProperty('Authorization')
  expect(vi.mocked(api.post).mock.calls[0][1]).toMatchObject({
    path: '/pg/images/edits',
    body_sha256: createHash('sha256').update(multipart).digest('hex'),
  })
})

it('keeps normal session authentication only on the current gateway', async () => {
  vi.mocked(api.post).mockResolvedValue({
    data: { data: [{ b64_json: 'aA==' }] },
  })
  const images = await generateImages(
    group,
    'gpt-image-2',
    '一轮明月',
    {},
    `${local()}/v1/`
  )
  expect(api.post).toHaveBeenCalledTimes(1)
  expect(api.post).toHaveBeenCalledWith(
    '/pg/images/generations?group=%E7%94%9F%E5%9B%BE+A',
    expect.anything(),
    expect.objectContaining({
      singleUseAuthorization: true,
      headers: { Accept: 'application/json; studio-images=inline' },
    })
  )
  expect(fetch).not.toHaveBeenCalled()
  expect(images).toHaveLength(1)
})

it('posts the exact authorized payload through the selected prefix without any login credentials', async () => {
  vi.mocked(api.post).mockResolvedValue({
    data: { success: true, data: grant },
  })
  vi.mocked(fetch)
    .mockResolvedValueOnce(compatible())
    .mockResolvedValueOnce(
      Response.json({
        candidates: [
          {
            content: {
              parts: [{ inlineData: { mimeType: 'image/png', data: 'aA==' } }],
            },
          },
        ],
      })
    )
  const images = await generateImages(
    group,
    'google/banana-pro',
    '明月',
    {},
    remote
  )
  const [probeCall, [destination, options]] = vi.mocked(fetch).mock.calls
  expect(probeCall[0]).toBe(
    'https://region.example.test/gateway/pg/image-studio/capabilities'
  )
  expect(probeCall[1]).toMatchObject({
    method: 'GET',
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
  })
  expect(probeCall[1]?.headers).toEqual({ 'X-Image-Studio-Probe': grant.probe })
  expect(probeCall[1]?.body).toBeUndefined()
  expect(JSON.stringify(probeCall)).not.toContain(grant.confirmation)
  expect(JSON.stringify(probeCall)).not.toContain(grant.ticket)

  const body = String(options?.body)
  expect(JSON.parse(body).contents[0].parts[0].text).toBe('明月')
  expect(api.post).toHaveBeenCalledTimes(1)
  expect(api.post).toHaveBeenCalledWith(
    '/api/user/image-studio/route-ticket',
    {
      base_url: remote,
      group,
      path: '/pg/models/google%2Fbanana-pro:generateContent',
      body_sha256: createHash('sha256').update(body).digest('hex'),
    },
    { singleUseAuthorization: true }
  )
  expect(destination).toBe(
    'https://region.example.test/gateway/pg/models/google%2Fbanana-pro:generateContent?group=%E7%94%9F%E5%9B%BE+A'
  )
  expect(options).toMatchObject({
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    method: 'POST',
  })
  expect(options?.headers).toEqual({
    'X-Image-Studio-Ticket': 'one-time-fixture',
    'Content-Type': 'application/json',
  })
  expect(images).toHaveLength(1)
})

it('does not submit after a rejected ticket and does not resubmit after an ambiguous network failure', async () => {
  vi.mocked(api.post).mockResolvedValueOnce({
    data: { success: false, message: 'unlisted route' },
  })
  await expect(
    generateImages(group, 'gpt-image-2', 'test', {}, remote)
  ).rejects.toThrow('unlisted route')
  expect(fetch).not.toHaveBeenCalled()
  vi.mocked(api.post).mockResolvedValueOnce({
    data: { success: true, data: grant },
  })
  vi.mocked(fetch)
    .mockResolvedValueOnce(compatible())
    .mockRejectedValueOnce(new TypeError('Failed to fetch'))
  const error = await remoteGeneration().catch((error: unknown) => error)
  expect(error).toBeInstanceOf(Error)
  expect(error).not.toBeInstanceOf(StudioRouteCompatibilityError)
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(api.post).toHaveBeenCalledTimes(2)
})

it('identifies an outdated issuer before contacting the selected URL', async () => {
  vi.mocked(api.post).mockRejectedValueOnce({ response: { status: 404 } })
  const error = await remoteGeneration().catch((e) => e)
  expect(error).toBeInstanceOf(StudioRouteCompatibilityError)
  expect(error.message).toContain('This site could not prepare the image route')
  expect(fetch).not.toHaveBeenCalled()
})

it.each([
  [
    'retired route',
    () => new Response(null, { status: 404 }),
    'Update the destination node',
  ],
  [
    'SPA fallback',
    () => new Response('<html>index</html>'),
    'Update the destination node',
  ],
  [
    'method unavailable',
    () => new Response(null, { status: 405 }),
    'Update the destination node',
  ],
  ['busy gateway', () => new Response('busy', { status: 503 }), 'HTTP 503'],
  ['rate limited', () => new Response('busy', { status: 429 }), 'HTTP 429'],
  [
    'independent account deployment',
    () =>
      Response.json({
        success: true,
        data: {
          protocol: 'image-studio-route-v1',
          confirmation: 'other-signature',
        },
      }),
    'share the main database',
  ],
])(
  'blocks %s before sending any paid POST or sensitive input',
  async (_, reply, message) => {
    vi.mocked(api.post).mockResolvedValue({
      data: { success: true, data: grant },
    })
    vi.mocked(fetch).mockResolvedValueOnce(reply())
    const result = await remoteGeneration().catch((e) => e)
    expect(result).toBeInstanceOf(StudioRouteCompatibilityError)
    expect(result.message).toContain(message)
    expect(fetch).toHaveBeenCalledTimes(1)
    const [url, options] = vi.mocked(fetch).mock.calls[0]
    expect(options?.method).toBe('GET')
    expect(options?.body).toBeUndefined()
    expect(JSON.stringify([url, options])).not.toContain(grant.ticket)
  }
)

it('preserves the upstream error after a successful route check', async () => {
  vi.mocked(api.post).mockResolvedValue({
    data: { success: true, data: grant },
  })
  vi.mocked(fetch)
    .mockResolvedValueOnce(compatible())
    .mockResolvedValueOnce(
      Response.json(
        { error: { message: 'upstream quota exhausted' } },
        { status: 429 }
      )
    )
  const error = await remoteGeneration().catch((e) => e)
  expect(error).toBeInstanceOf(Error)
  expect(error).not.toBeInstanceOf(StudioRouteCompatibilityError)
  expect(error.message).toBe('upstream quota exhausted')
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('reports a non-JSON upstream HTTP error with its status and no fallback', async () => {
  vi.mocked(api.post).mockResolvedValue({
    data: { success: true, data: grant },
  })
  vi.mocked(fetch)
    .mockResolvedValueOnce(compatible())
    .mockResolvedValueOnce(
      new Response('<html>bad gateway</html>', { status: 502 })
    )
  const error = await remoteGeneration().catch((e) => e)
  expect(error).not.toBeInstanceOf(StudioRouteCompatibilityError)
  expect(error.message).toContain('HTTP 502')
  expect(fetch).toHaveBeenCalledTimes(2)
})
