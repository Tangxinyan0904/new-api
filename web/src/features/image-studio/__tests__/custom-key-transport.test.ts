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
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { api, getFreshAuthHeaders } from '@/lib/api'

import { generateImages } from '../api'

vi.mock('@/lib/api', () => ({
  api: { post: vi.fn() },
  getFreshAuthHeaders: vi.fn(),
}))
vi.mock('i18next', () => ({
  default: {
    t: (key: string, values?: { status?: number }) =>
      key.replace('{{status}}', String(values?.status ?? '')),
  },
}))

const address = 'https://region.example.test/gateway/v1/'
const testKey = 'sample-image-key'
beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('fetch', vi.fn())
  vi.mocked(getFreshAuthHeaders).mockResolvedValue({
    Authorization: 'Bearer local-session-fixture',
  })
})
afterEach(() => vi.unstubAllGlobals())

it.each([true, false])(
  'uses a multipart edit with a supplied key, same site %s',
  async (sameSite) => {
    vi.mocked(fetch).mockResolvedValue(
      Response.json({ data: [{ b64_json: 'eA==' }] })
    )
    const reference = new File(['image'], 'my-file.png', { type: 'image/png' })
    await generateImages(
      '生图',
      'nano-banana-3',
      'blue',
      { size: '2K', task: 'upscale' },
      sameSite ? window.location.origin : address,
      testKey,
      [reference]
    )
    const [path, options] = vi.mocked(fetch).mock.calls[0]
    expect(path).toBe(
      sameSite ? '/v1/images/edits' : '/api/user/image-studio/key-generation'
    )
    const body = options?.body as FormData
    expect(body.get('task')).toBe('upscale')
    expect(body.get('base_url')).toBe(sameSite ? null : address)
    expect(body.get('group')).toBe(sameSite ? null : '生图')
    expect(body.getAll('image[]')).toHaveLength(1)
    expect(options?.headers).not.toHaveProperty('Content-Type')
    expect(options?.headers).toMatchObject(
      sameSite
        ? { Authorization: `Bearer ${testKey}` }
        : {
            'X-Image-Studio-API-Key': testKey,
            Authorization: 'Bearer local-session-fixture',
          }
    )
  }
)

it('submits a selected remote line through this site without a route ticket or cross-origin browser credentials', async () => {
  vi.mocked(fetch).mockResolvedValue(
    Response.json({ data: [{ b64_json: 'aA==' }] })
  )
  const images = await generateImages(
    '生图',
    'gpt-image-2',
    'a moon',
    {},
    address,
    testKey
  )
  expect(images).toHaveLength(1)
  expect(api.post).not.toHaveBeenCalled()
  expect(fetch).toHaveBeenCalledTimes(1)
  const [url, options] = vi.mocked(fetch).mock.calls[0]
  expect(url).toBe('/api/user/image-studio/key-generation')
  expect(options).toMatchObject({
    method: 'POST',
    credentials: 'omit',
    redirect: 'error',
    headers: {
      Authorization: 'Bearer local-session-fixture',
      Accept: 'application/json; studio-images=inline',
      'X-Image-Studio-API-Key': testKey,
      'Content-Type': 'application/json',
    },
  })
  expect(JSON.parse(String(options?.body))).toEqual({
    base_url: address,
    group: '生图',
    model: 'gpt-image-2',
    request: { model: 'gpt-image-2', prompt: 'a moon' },
  })
})

it.each([
  ['gpt-image-2', '/v1/images/generations'],
  ['google/banana-pro', '/v1beta/models/google%2Fbanana-pro:generateContent'],
])(
  'uses the standard API for a key issued on the current site (%s)',
  async (model, path) => {
    vi.mocked(fetch).mockResolvedValue(Response.json({ data: [] }))
    await generateImages(
      '生图',
      model,
      'a moon',
      {},
      window.location.origin,
      testKey
    )
    expect(getFreshAuthHeaders).not.toHaveBeenCalled()
    expect(api.post).not.toHaveBeenCalled()
    const [url, options] = vi.mocked(fetch).mock.calls[0]
    expect(url).toBe(path)
    expect(options).toMatchObject({
      credentials: 'omit',
      redirect: 'error',
      headers: { Authorization: `Bearer ${testKey}` },
    })
    expect(String(options?.body)).not.toContain(testKey)
  }
)

it('does not fall back to session billing if a key is blank, invalid or rejected', async () => {
  for (const key of ['  ', 'a\r\nb']) {
    await expect(
      generateImages('生图', 'gpt-image-2', 'test', {}, address, key)
    ).rejects.toThrow()
  }
  expect(fetch).not.toHaveBeenCalled()
  vi.mocked(fetch).mockResolvedValue(
    Response.json({ error: { message: `invalid ${testKey}` } }, { status: 401 })
  )
  await expect(
    generateImages(
      '生图',
      'gpt-image-2',
      'test',
      {},
      window.location.origin,
      testKey
    )
  ).rejects.toThrow('HTTP 401')
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(api.post).not.toHaveBeenCalled()
})

it('keeps the key out of requests when the page is insecure or the local login is missing', async () => {
  vi.stubGlobal('isSecureContext', false)
  await expect(
    generateImages('生图', 'gpt-image-2', 'test', {}, address, testKey)
  ).rejects.toThrow('Use HTTPS or localhost')
  expect(getFreshAuthHeaders).not.toHaveBeenCalled()
  vi.stubGlobal('isSecureContext', true)
  vi.mocked(getFreshAuthHeaders).mockResolvedValue({
    'Content-Type': 'application/json',
  })
  await expect(
    generateImages('生图', 'gpt-image-2', 'test', {}, address, testKey)
  ).rejects.toThrow('Session expired!')
  expect(fetch).not.toHaveBeenCalled()
  expect(api.post).not.toHaveBeenCalled()
})
