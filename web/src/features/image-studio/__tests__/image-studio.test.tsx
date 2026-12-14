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
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi, beforeEach } from 'vitest'

import { getUserGroups, getUserModels } from '@/features/playground/api'
import { api } from '@/lib/api'
import { STATUS_QUERY_KEY } from '@/lib/status-query'
import { createImageStudioDraftStore } from '@/stores/image-studio-draft-store'
import { useSystemConfigStore } from '@/stores/system-config-store'

import { ImageStudio } from '..'
import * as imageApi from '../api'
import { readGeneratedImages } from '../api'
import * as files from '../image-file'
import * as history from '../image-history'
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
vi.mock('react-i18next', async () => {
  const { createInstance } = await import('i18next')
  const i18n = createInstance()
  await i18n.init({ lng: 'en', resources: { en: { translation: {} } } })
  return { useTranslation: () => ({ t: i18n.t.bind(i18n), i18n }) }
})
vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof imageApi>()),
  getImageStudioPricing: vi.fn(),
}))
let signedInUserID = 1
vi.mock('@/stores/auth-store', () => ({
  useAuthStore: (select: (s: { auth: { user: { id: number } } }) => number) =>
    select({ auth: { user: { id: signedInUserID } } }),
}))

describe('image studio', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(imageApi.getImageStudioPricing).mockRejectedValue(
      new Error('No pricing')
    )
    signedInUserID = 1
    window.localStorage.clear()
  })
  it('shows the current group’s estimate as soon as a model is selected and updates it for the requested count', async () => {
    const fullPrice = '生图 A'
    const discount = '生图 B'
    const model = 'gpt-image-2'
    vi.mocked(getUserGroups).mockResolvedValue(
      [fullPrice, discount].map((name) => ({
        value: name,
        label: name,
        ratio: 1,
      }))
    )
    vi.mocked(getUserModels).mockResolvedValue([{ value: model, label: model }])
    vi.mocked(imageApi.getImageStudioPricing).mockImplementation(
      async (group) => ({
        group_ratio: group === discount ? 0.25 : 1,
        model: {
          id: 1,
          model_name: model,
          quota_type: 1,
          model_price: 0.08,
          model_ratio: 0,
          completion_ratio: 0,
          enable_groups: [group],
        },
      })
    )
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    client.setQueryData(STATUS_QUERY_KEY, { api_info: [] })
    const user = userEvent.setup()
    render(
      <QueryClientProvider client={client}>
        <ImageStudio />
      </QueryClientProvider>
    )
    const selectGroup = await screen.findByRole('combobox', { name: 'Group' })
    expect(screen.queryByText('Estimated charge')).toBeNull()
    await user.click(selectGroup)
    await user.click(await screen.findByRole('option', { name: fullPrice }))
    const selectModel = screen.getByRole('combobox', { name: 'Model' })
    await user.click(selectModel)
    await user.click(await screen.findByRole('option', { name: model }))
    expect(await screen.findByText('$0.08')).toBeVisible()
    await user.selectOptions(
      screen.getByLabelText('Number of images to generate'),
      '3'
    )
    expect(screen.getByText('$0.24')).toBeVisible()
    await user.click(selectGroup)
    await user.click(await screen.findByRole('option', { name: discount }))
    expect(screen.queryByText('$0.24')).toBeNull()
    await user.click(selectModel)
    await user.click(await screen.findByRole('option', { name: model }))
    expect(await screen.findByText('$0.02')).toBeVisible()
    expect(screen.getByText(/\$0\.08\/image.*0\.25/)).toBeVisible()
    await user.selectOptions(
      screen.getByLabelText('Authentication Method'),
      'api-key'
    )
    expect(screen.getByText('Site reference price')).toBeVisible()
    expect(screen.queryByText('Estimated charge')).toBeNull()
    expect(api.post).not.toHaveBeenCalled()
    client.clear()
  })
  it.each([
    {
      label: 'Image Out',
      price: '2.5',
      billing: {
        billing_mode: 'tiered_expr',
        billing_expr: 'tier("base", p * 2 + c * 8 + img_o * 10)',
      },
    },
    {
      label: 'Image In',
      price: '1.75',
      billing: { model_ratio: 7, image_ratio: 1 },
    },
  ])(
    'shows the effective $label rate when one dollar buys a million quota units',
    async ({ label, price, billing }) => {
      const group = '生图'
      const model = 'gemini-3-pro-image'
      window.localStorage.setItem(
        'image-studio-draft:v1:1',
        JSON.stringify({ group, model })
      )
      vi.mocked(getUserGroups).mockResolvedValue([
        { value: group, label: group, ratio: 0.25 },
      ])
      vi.mocked(getUserModels).mockResolvedValue([
        { value: model, label: model },
      ])
      vi.mocked(imageApi.getImageStudioPricing).mockResolvedValue({
        group_ratio: 0.25,
        model: {
          id: 1,
          model_name: model,
          enable_groups: [group],
          quota_type: 0,
          model_ratio: 0,
          completion_ratio: 0,
          ...billing,
        },
      })
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      })
      client.setQueryData(STATUS_QUERY_KEY, { api_info: [] })
      const currency = useSystemConfigStore.getState().config.currency
      useSystemConfigStore
        .getState()
        .setConfig({ currency: { ...currency, quotaPerUnit: 1_000_000 } })
      const view = render(
        <QueryClientProvider client={client}>
          <ImageStudio />
        </QueryClientProvider>
      )
      try {
        expect(await screen.findByText('Billed on actual usage')).toBeVisible()
        expect(screen.getByText(label).parentElement).toHaveTextContent(price)
        expect(screen.getByText(/0\.25/)).toBeVisible()
      } finally {
        view.unmount()
        useSystemConfigStore.getState().setConfig({ currency })
        client.clear()
      }
    }
  )
  it('recovers from damaged drafts and discards obsolete model parameters', () => {
    const key = 'image-studio-draft:v1:1'
    window.localStorage.setItem(key, '{')
    const empty = createImageStudioDraftStore(1).getState().draft
    expect(empty.prompt).toBe('')
    expect(empty.values).toEqual({})

    window.localStorage.setItem(
      key,
      JSON.stringify({
        model: 'gpt-image-2',
        prompt: 'Draft',
        values: {
          quality: 'high',
          size: 'obsolete',
          background: 'transparent',
          output_format: 'jpeg',
          compression: '0',
          ticket: 'discard',
        },
        images: ['discard'],
      })
    )
    const restored = createImageStudioDraftStore(1).getState().draft
    expect(restored).toEqual({
      group: '',
      selectedURL: '',
      authMode: 'account',
      prompt: 'Draft',
      model: 'gpt-image-2',
      values: { quality: 'high', output_format: 'jpeg', compression: '0' },
    })
  })
  it('restores the signed-in user’s draft after navigation and reload without generating again', async () => {
    const jp = 'https://jp.example.test'
    const groups = [{ value: '生图 A', label: '生图 A', ratio: 1 }]
    const models = [{ value: 'gpt-image-2', label: 'gpt-image-2' }]
    vi.mocked(getUserGroups).mockResolvedValue(groups)
    vi.mocked(getUserModels).mockResolvedValue(models)
    function mount() {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: Infinity } },
      })
      client.setQueryData(STATUS_QUERY_KEY, {
        api_info: [{ route: 'Japan', url: jp }],
      })
      const view = render(
        <QueryClientProvider client={client}>
          <ImageStudio />
        </QueryClientProvider>
      )
      return () => {
        view.unmount()
        client.clear()
      }
    }
    const user = userEvent.setup()
    let leave = mount()
    await user.selectOptions(await screen.findByLabelText('Request URL'), jp)
    await user.click(screen.getByRole('combobox', { name: 'Group' }))
    await user.click(await screen.findByRole('option', { name: '生图 A' }))
    await user.click(screen.getByRole('combobox', { name: 'Model' }))
    await user.click(await screen.findByRole('option', { name: 'gpt-image-2' }))
    await user.selectOptions(screen.getByLabelText('Image quality'), 'high')
    await user.type(screen.getByLabelText('Image prompt'), 'Skyline at dawn')
    leave()

    signedInUserID = 2
    leave = mount()
    expect(await screen.findByLabelText('Image prompt')).toHaveValue('')
    expect(screen.getByRole('combobox', { name: 'Model' })).toBeDisabled()
    expect(screen.getByLabelText('Request URL')).toHaveValue(
      window.location.origin
    )
    leave()

    signedInUserID = 1
    leave = mount()
    expect(await screen.findByLabelText('Image prompt')).toHaveValue(
      'Skyline at dawn'
    )
    expect(screen.getByLabelText('Request URL')).toHaveValue(jp)
    expect(await screen.findByLabelText('Image quality')).toHaveValue('high')
    expect(screen.getByRole('button', { name: 'Generate image' })).toBeEnabled()
    expect(api.post).not.toHaveBeenCalled()
    leave()

    vi.mocked(getUserGroups).mockResolvedValue([
      { value: '新的生图', label: '新的生图', ratio: 1 },
    ])
    leave = mount()
    expect(await screen.findByLabelText('Image prompt')).toHaveValue(
      'Skyline at dawn'
    )
    expect(screen.getByRole('combobox', { name: 'Model' })).toBeDisabled()
    expect(
      screen.getByRole('button', { name: 'Generate image' })
    ).toBeDisabled()
    leave()
  })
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
    expect(await screen.findByText('Estimate unavailable')).toBeVisible()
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
      expect(screen.getByText('Main')).toBeInTheDocument()
      expect(
        screen.getByRole('option', {
          name: new RegExp('Japan.*jp.example.test'),
        })
      ).toBeVisible()
      expect(
        screen.queryByRole('option', { name: /Unsafe|Duplicate/ })
      ).toBeNull()
      await user.selectOptions(select, jp)
      const displayedAddress = screen.getByText(jp)
      expect(displayedAddress.parentElement).toHaveTextContent('Japan')
      expect(screen.queryByText('Main')).toBeNull()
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
        jp,
        undefined
      )
    } finally {
      generate.mockRestore()
      client.clear()
    }
  })
  it('uses a separate key for the selected address and never restores its value from a draft', async () => {
    const jp = 'https://jp.example.test'
    const draftKey = 'image-studio-draft:v1:1'
    window.localStorage.setItem(
      draftKey,
      JSON.stringify({
        group: '生图',
        model: 'gpt-image-2',
        prompt: 'A red apple',
        selectedURL: jp,
      })
    )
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
    client.setQueryData(STATUS_QUERY_KEY, {
      api_info: [{ url: jp, route: 'Japan' }],
    })
    const mount = () =>
      render(
        <QueryClientProvider client={client}>
          <ImageStudio />
        </QueryClientProvider>
      )
    const user = userEvent.setup()
    try {
      const page = mount()
      const mode = await screen.findByLabelText('Authentication Method')
      const submit = screen.getByRole('button', { name: 'Generate image' })
      await user.selectOptions(mode, 'api-key')
      expect(submit).toBeDisabled()
      const input = screen.getByLabelText('API Key', { exact: true })
      expect(input).toHaveAttribute('type', 'password')
      await user.type(input, 'fixture-jp-only')
      await user.click(submit)
      expect(generate).toHaveBeenCalledWith(
        '生图',
        'gpt-image-2',
        'A red apple',
        {},
        jp,
        'fixture-jp-only'
      )
      await user.clear(input)
      await user.type(input, 'updated-jp-fixture')
      await user.click(submit)
      expect(generate).toHaveBeenLastCalledWith(
        '生图',
        'gpt-image-2',
        'A red apple',
        {},
        jp,
        'updated-jp-fixture'
      )
      await user.selectOptions(
        screen.getByRole('combobox', { name: 'Request URL' }),
        window.location.origin
      )
      expect(screen.getByLabelText('API Key', { exact: true })).toHaveValue('')
      expect(submit).toBeDisabled()
      await user.selectOptions(
        screen.getByRole('combobox', { name: 'Request URL' }),
        jp
      )
      expect(screen.getByLabelText('API Key', { exact: true })).toHaveValue('')
      await user.type(
        screen.getByLabelText('API Key', { exact: true }),
        'temporary-fixture'
      )
      await user.type(screen.getByLabelText('Image prompt'), '.')
      expect(window.localStorage.getItem(draftKey)).not.toMatch(/fixture/)
      page.unmount()
      mount()
      expect(await screen.findByLabelText('Authentication Method')).toHaveValue(
        'api-key'
      )
      expect(screen.getByLabelText('API Key', { exact: true })).toHaveValue('')
      expect(
        screen.getByRole('button', { name: 'Generate image' })
      ).toBeDisabled()
      expect(
        screen.getByRole('combobox', { name: 'Request URL' }).tagName
      ).toBe('SELECT')
      expect(generate).toHaveBeenCalledTimes(2)
    } finally {
      client.clear()
      generate.mockRestore()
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

function deferredResult<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function setupGalleryGeneration() {
  vi.mocked(getUserGroups).mockResolvedValue([
    { value: '生图', label: '生图', ratio: 1 },
  ])
  vi.mocked(getUserModels).mockResolvedValue([
    { value: 'gpt-image-2', label: 'gpt-image-2' },
  ])
  localStorage.setItem(
    'image-studio-draft:v1:1',
    JSON.stringify({
      group: '生图',
      model: 'gpt-image-2',
      prompt: 'An apple',
    })
  )
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  client.setQueryData(STATUS_QUERY_KEY, { api_info: [] })
  const page = () => (
    <QueryClientProvider client={client}>
      <ImageStudio />
    </QueryClientProvider>
  )
  return { client, page }
}

it('saves an in-flight generation for the account that started it after an account switch', async () => {
  signedInUserID = 1
  const { client, page } = setupGalleryGeneration()
  const stored: history.StoredStudioImage[] = []
  const list = vi
    .spyOn(history, 'listStudioImages')
    .mockImplementation(async (userID) =>
      stored.filter((item) => item.userID === userID)
    )
  const save = vi
    .spyOn(history, 'saveStudioImages')
    .mockImplementation(async (userID, rows) => {
      stored.push(...rows.map((row) => ({ ...row, userID })))
    })
  const image = {
    id: 'first-account',
    src: 'https://cdn.example.test/first',
    extension: '',
  }
  const blob = new Blob(['png'], { type: 'image/png' })
  const read = vi.spyOn(files, 'readStudioImageBlob').mockResolvedValue(blob)
  const generated = deferredResult<imageApi.StudioImage[]>()
  const post = vi
    .spyOn(imageApi, 'generateImages')
    .mockReturnValue(generated.promise)
  vi.stubGlobal(
    'URL',
    Object.assign(class extends URL {}, {
      createObjectURL: vi.fn(() => 'blob:account-one'),
      revokeObjectURL: vi.fn(),
    })
  )
  try {
    const user = userEvent.setup()
    const view = render(page())
    const generate = await screen.findByRole('button', {
      name: 'Generate image',
    })
    await waitFor(() => expect(generate).toBeEnabled())
    await user.click(generate)
    signedInUserID = 2
    view.rerender(page())
    await waitFor(() => expect(list).toHaveBeenCalledWith(2))
    await act(async () => generated.resolve([image]))
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(1, [
        expect.objectContaining({ id: image.id, blob }),
      ])
    )
    expect(screen.queryByRole('img', { name: 'Generated image' })).toBeNull()
    signedInUserID = 1
    view.rerender(page())
    await waitFor(() =>
      expect(
        screen.getByRole('img', { name: 'Generated image' })
      ).toHaveAttribute('src', 'blob:account-one')
    )
    expect(post).toHaveBeenCalledTimes(1)
  } finally {
    list.mockRestore()
    save.mockRestore()
    read.mockRestore()
    post.mockRestore()
    vi.unstubAllGlobals()
    client.clear()
    signedInUserID = 1
  }
})

it('keeps the current image downloadable even if the browser cannot save it', async () => {
  signedInUserID = 1
  const { client, page } = setupGalleryGeneration()
  const list = vi.spyOn(history, 'listStudioImages').mockResolvedValue([])
  const save = vi
    .spyOn(history, 'saveStudioImages')
    .mockRejectedValue(new DOMException('Full', 'QuotaExceededError'))
  const image = {
    id: 'on-page',
    src: 'https://cdn.example.test/open',
    extension: '',
  }
  const blob = new Blob(['sample'], { type: 'image/png' })
  const reading = deferredResult<Blob>()
  const read = vi
    .spyOn(files, 'readStudioImageBlob')
    .mockReturnValue(reading.promise)
  const download = vi
    .spyOn(files, 'downloadStudioImage')
    .mockImplementation(() => {})
  const post = vi.spyOn(imageApi, 'generateImages').mockResolvedValue([image])
  try {
    const user = userEvent.setup()
    render(page())
    const generate = await screen.findByRole('button', {
      name: 'Generate image',
    })
    await waitFor(() => expect(generate).toBeEnabled())
    await user.click(generate)
    expect(
      await screen.findByRole('img', { name: 'Generated image' })
    ).toHaveAttribute('src', image.src)
    await user.click(screen.getByRole('button', { name: 'Download' }))
    await act(async () => reading.resolve(blob))
    expect(
      await screen.findByText('This image could not be saved in this browser.')
    ).toBeVisible()
    await waitFor(() => expect(download).toHaveBeenCalledWith(blob, image.id))
    expect(read).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledTimes(1)
  } finally {
    list.mockRestore()
    save.mockRestore()
    read.mockRestore()
    download.mockRestore()
    post.mockRestore()
    client.clear()
  }
})
