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
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi, beforeEach } from 'vitest'

import { getUserGroups, getUserModels } from '@/features/playground/api'
import { api } from '@/lib/api'
import { STATUS_QUERY_KEY } from '@/lib/status-query'

import { ImageStudio } from '..'
import * as imageApi from '../api'
import { readGeneratedImages } from '../api'
import {
  imageParameters,
  makeImageRequest,
  validCustomSize,
} from '../parameters'
import { normalizeStudioBaseURL } from '../request-url'

vi.mock('@/lib/api', () => ({ api: { post: vi.fn() } }))
vi.mock('@/features/playground/api', () => ({
  getUserGroups: vi.fn(),
  getUserModels: vi.fn(),
}))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock('@/stores/auth-store', () => ({
  useAuthStore: (select: (s: { auth: { user: { id: number } } }) => number) =>
    select({ auth: { user: { id: 1 } } }),
}))

describe('image studio', () => {
  beforeEach(() => vi.clearAllMocks())
  it('offers only entitled image groups, then their models, and submits using the site session', async () => {
    vi.mocked(getUserGroups).mockResolvedValue([
      { value: 'VIP', label: 'VIP', desc: '生图', ratio: 1 },
      { value: '会员生图', label: '会员生图', ratio: 1 },
    ])
    vi.mocked(getUserModels).mockResolvedValue([
      { value: 'my-BANANA-pro', label: 'my-BANANA-pro' },
    ])
    vi.mocked(api.post).mockResolvedValue({
      data: {
        candidates: [
          {
            content: {
              parts: [{ inlineData: { mimeType: 'image/png', data: 'aAA=' } }],
            },
          },
        ],
      },
    })
    const user = userEvent.setup()
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    client.setQueryData(STATUS_QUERY_KEY, { api_info: [] })
    render(
      <QueryClientProvider client={client}>
        <ImageStudio />
      </QueryClientProvider>
    )
    const group = await screen.findByRole('combobox', { name: 'Group' })
    expect(getUserModels).not.toHaveBeenCalled()
    expect(screen.getByRole('combobox', { name: 'Model' })).toBeDisabled()
    await user.click(group)
    expect(screen.queryByRole('option', { name: 'VIP' })).toBeNull()
    await user.click(await screen.findByRole('option', { name: '会员生图' }))
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'Model' })).toBeEnabled()
    )
    expect(getUserModels).toHaveBeenCalledWith('会员生图')
    await user.click(screen.getByRole('combobox', { name: 'Model' }))
    await user.click(
      await screen.findByRole('option', { name: 'my-BANANA-pro' })
    )
    expect(screen.queryByLabelText('Image quality')).toBeNull()
    await user.selectOptions(screen.getByLabelText('Aspect ratio'), '16:9')
    await user.selectOptions(screen.getByLabelText('Output resolution'), '2K')
    await user.type(screen.getByLabelText('Image prompt'), 'Test composition')
    await user.click(screen.getByRole('button', { name: 'Generate image' }))
    expect(
      await screen.findByRole('img', { name: 'Generated image' })
    ).toHaveAttribute('src', 'data:image/png;base64,aAA=')
    expect(api.post).toHaveBeenCalledWith(
      `/pg/models/my-BANANA-pro:generateContent?group=${encodeURIComponent('会员生图')}`,
      {
        contents: [{ role: 'user', parts: [{ text: 'Test composition' }] }],
        generationConfig: {
          responseModalities: ['TEXT', 'IMAGE'],
          imageConfig: { aspectRatio: '16:9', imageSize: '2K' },
        },
      },
      expect.objectContaining({ singleUseAuthorization: true })
    )
    client.clear()
  })
  it('offers configured request URLs and submits the selected address', async () => {
    vi.mocked(getUserGroups).mockResolvedValue([
      { value: '生图', label: '生图', ratio: 1 },
    ])
    vi.mocked(getUserModels).mockResolvedValue([
      { value: 'gpt-image-2', label: 'gpt-image-2' },
    ])
    const generate = vi.spyOn(imageApi, 'generateImages').mockResolvedValue([])
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    })
    const jp = 'https://jp.example.test/gateway/v1/'
    client.setQueryData(STATUS_QUERY_KEY, {
      api_info_enabled: true,
      api_info: [
        { route: 'Main', url: `${window.location.origin}/v1` },
        { route: 'Japan', url: jp },
        { route: 'Duplicate', url: 'https://jp.example.test/gateway/' },
        { route: 'Unsafe', url: 'http://unsafe.example.test' },
      ],
    })
    const user = userEvent.setup()
    try {
      render(
        <QueryClientProvider client={client}>
          <ImageStudio />
        </QueryClientProvider>
      )
      const select = await screen.findByRole('combobox', {
        name: 'Request URL',
      })
      expect(select).toHaveDisplayValue(new RegExp('Main'))
      expect(
        screen.getByRole('option', {
          name: new RegExp('Japan.*jp.example.test'),
        })
      ).toBeVisible()
      expect(
        screen.queryByRole('option', { name: /Unsafe|Duplicate/ })
      ).toBeNull()
      await user.selectOptions(select, jp)
      await user.click(screen.getByRole('combobox', { name: 'Group' }))
      await user.click(await screen.findByRole('option', { name: '生图' }))
      await user.click(await screen.findByRole('combobox', { name: 'Model' }))
      await user.click(
        await screen.findByRole('option', { name: 'gpt-image-2' })
      )
      await user.type(screen.getByLabelText('Image prompt'), 'A red apple')
      await user.click(screen.getByRole('button', { name: 'Generate image' }))
      expect(generate).toHaveBeenCalledWith(
        '生图',
        'gpt-image-2',
        'A red apple',
        {},
        jp
      )
    } finally {
      generate.mockRestore()
      client.clear()
    }
  })
  it('normalizes configured API prefixes and rejects unsafe endpoints', () => {
    const origin = 'http://localhost:31880'
    expect(normalizeStudioBaseURL(`${origin}/v1/`, origin)).toBe(origin)
    expect(
      normalizeStudioBaseURL('https://jp.example.test/gateway/v1/', origin)
    ).toBe('https://jp.example.test/gateway')
    for (const raw of [
      'http://other.test',
      'ftp://other.test',
      '//other.test',
      'https://user@jp.example.test',
      'https://@jp.example.test',
      'https://jp.example.test/gateway/%2e%2e/v1',
      'http://localhost:31880/proxy/v1',
      'https://jp.example.test/?a',
      'https://jp.example.test/#fragment',
    ]) {
      expect(normalizeStudioBaseURL(raw, origin)).toBeNull()
    }
  })
  it('keeps GPT-only settings out of Gemini requests and preserves zero JPEG compression', () => {
    const values = {
      n: '3',
      quality: 'high',
      output_format: 'jpeg',
      background: 'transparent',
      compression: '0',
      imageSize: '4K',
    }
    const req = makeImageRequest('生图', 'gpt-image-1.5', 'p', values)
    expect(req.body).toEqual({
      model: 'gpt-image-1.5',
      prompt: 'p',
      n: 3,
      quality: 'high',
      output_format: 'jpeg',
      output_compression: 0,
    })
    expect(
      makeImageRequest('生图', 'Gemini-2.5-flash-image', 'p', values).body
    ).toEqual({
      contents: [{ role: 'user', parts: [{ text: 'p' }] }],
      generationConfig: {
        responseModalities: ['TEXT', 'IMAGE'],
        imageConfig: {},
      },
    })
  })
  it('exposes generation controls for the selected model family', () => {
    const modes = (model: string, key: string) =>
      imageParameters(model, {}).find((p) => p.key === key)?.choices
    expect(modes('My-GEMINI-3.1-flash-image', 'imageSize')).toContain('512')
    expect(modes('nano-banana-2.1', 'imageSize')).not.toContain('512')
    expect(modes('dall-e-3', 'n')).toBeUndefined()
    expect(modes('dall-e-3', 'quality')).toContain('hd')
    expect(modes('gpt-image-2.6-flare', 'complexity')).toContain('high')
    expect(modes('compatible-image', 'complexity')).toBeUndefined()
    expect(validCustomSize('1536x864')).toBe(true)
    expect(validCustomSize('8192x128')).toBe(false)
  })
  it('renders only valid image parts and accepts URL and base64 OpenAI results', () => {
    expect(
      readGeneratedImages(
        {
          candidates: [
            {
              content: {
                parts: [
                  {
                    thought: true,
                    inlineData: { mimeType: 'image/png', data: 'ignored' },
                  },
                  { inlineData: { mimeType: 'text/html', data: 'invalid' } },
                ],
              },
            },
          ],
        },
        'gemini'
      )
    ).toEqual([])
    const result = readGeneratedImages(
      {
        data: [
          { url: 'javascript:never' },
          { url: 'https://example.test/a' },
          { b64_json: 'dA==' },
        ],
      },
      'other',
      'webp'
    )
    expect(result.map((x) => x.src)).toEqual([
      'https://example.test/a',
      'data:image/webp;base64,dA==',
    ])
    const embedded = 'data:image/jpeg;base64,dA=='
    expect(
      readGeneratedImages({ data: { url: embedded } }, 'compatible')
    ).toEqual([expect.objectContaining({ src: embedded, extension: 'jpeg' })])
  })
})
