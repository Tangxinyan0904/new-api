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
import { createHash, webcrypto } from 'node:crypto'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import { generateImages } from '../api'

vi.mock('@/lib/api', () => ({ api: { post: vi.fn() } }))
vi.mock('i18next', () => ({ default: { t: (key: string) => key } }))

const remote = 'https://region.example.test/gateway/v1/'
const local = () => window.location.origin
const group = '生图 A'

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('fetch', vi.fn())
})
afterEach(() => vi.unstubAllGlobals())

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
    expect.objectContaining({ singleUseAuthorization: true })
  )
  expect(fetch).not.toHaveBeenCalled()
  expect(images).toHaveLength(1)
})

it('posts the exact authorized payload through the selected prefix without any login credentials', async () => {
  vi.mocked(api.post).mockResolvedValue({
    data: { success: true, data: { ticket: 'one-time-fixture' } },
  })
  vi.mocked(fetch).mockResolvedValue(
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
  const [destination, options] = vi.mocked(fetch).mock.calls[0]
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
    data: { success: true, data: { ticket: 'one-time-fixture' } },
  })
  vi.mocked(fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'))
  await expect(
    generateImages(group, 'gpt-image-2', 'test', {}, remote)
  ).rejects.toThrow('The selected API address could not be reached')
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(api.post).toHaveBeenCalledTimes(2)
})
