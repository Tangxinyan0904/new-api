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
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'
import { useAuthStore } from '@/stores/auth-store'

import { GuidePage, type GuideKeyPickerRenderer } from '../guide-page'

let queryClient: QueryClient
const http = api as unknown as {
  get: (path: string, params?: unknown) => Promise<{ data: unknown }>
}
let emptyModels = false
let extraModels: string[] = []
const baseURL = 'https://guide-fixture.example/gateway'
beforeEach(() => {
  emptyModels = false
  extraModels = []
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  vi.spyOn(http, 'get').mockImplementation(async (path) => {
    if (path.startsWith('/api/notice')) {
      return { data: { success: true, data: '' } }
    }
    if (path === '/api/status') {
      return {
        data: {
          success: true,
          data: {
            api_info: [{ url: `${baseURL}/v1`, route: 'Test line' }],
            api_info_enabled: true,
          },
        },
      }
    }
    if (path === '/api/pricing') {
      return {
        data: {
          success: true,
          data: emptyModels
            ? []
            : [
                ...extraModels.map((model_name) => ({
                  model_name,
                  supported_endpoint_types: ['openai'],
                })),
                {
                  model_name: 'gpt-example',
                  supported_endpoint_types: ['openai', 'openai-response'],
                },
                {
                  model_name: 'claude-example',
                  supported_endpoint_types: ['anthropic'],
                },
              ],
          vendors: [],
        },
      }
    }
    if (path === '/api/user/models') {
      return {
        data: {
          success: true,
          data: emptyModels ? [] : ['gpt-example', 'claude-example'],
        },
      }
    }
    return { data: { success: true, data: [] } }
  })
})
afterEach(() => {
  cleanup()
  queryClient.clear()
  useAuthStore.setState(useAuthStore.getInitialState(), true)
  window.localStorage.clear()
})
async function renderGuide(
  initial?: string,
  renderKeyPicker?: GuideKeyPickerRenderer
) {
  function Wrapper() {
    const [agent, setAgent] = useState(initial)
    return (
      <GuidePage
        agent={agent}
        onAgentChange={setAgent}
        renderKeyPicker={renderKeyPicker}
      />
    )
  }
  const router = createRouter({
    routeTree: createRootRoute({ component: Wrapper }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  await router.load()
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
}

it('lets visitors filter desktop clients, open a guide and browse the mobile directory', async () => {
  const user = userEvent.setup()
  await renderGuide()
  const heading = await screen.findByRole('heading', {
    name: 'Client setup guide',
  })
  expect(heading).toBeVisible()
  expect(
    within(screen.getByRole('region', { name: 'Getting started' })).getByText(
      /Import to CC Switch/
    )
  ).toBeVisible()
  const search = screen.getByRole('textbox', { name: 'Search clients' })
  await user.type(search, 'not-a-client')
  expect(screen.getByText('No matching clients')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Clear filters' }))
  await user.click(screen.getByRole('button', { name: 'Terminal' }))
  expect(screen.queryByRole('button', { name: /Cursor/ })).toBeNull()
  await user.type(search, 'codex')
  await user.click(screen.getByRole('button', { name: /Codex/ }))
  expect(await screen.findByRole('heading', { name: 'Codex' })).toBeVisible()
  expect(screen.getByRole('link', { name: 'Official site' })).toHaveAttribute(
    'href',
    expect.stringContaining('openai.com/')
  )
  await user.click(screen.getByRole('button', { name: 'All clients' }))
  await user.click(screen.getByRole('button', { name: 'Mobile' }))
  expect(screen.getByRole('button', { name: 'Chatbox' })).toBeVisible()
  expect(screen.queryByRole('button', { name: /Codex/ })).toBeNull()
})

it('uses only configured addresses, and switches the shell without adding another /v1', async () => {
  const user = userEvent.setup()
  await renderGuide('codex')
  const line = await screen.findByRole('combobox', { name: 'API address' })
  await screen.findByRole('option', { name: /Test line/ })
  await user.selectOptions(line, baseURL)
  await user.selectOptions(
    screen.getByRole('combobox', { name: 'Shell' }),
    'powershell'
  )
  const copy = screen.getByRole('button', { name: 'Copy ~/.codex/config.toml' })
  await user.click(copy)
  const config = await navigator.clipboard.readText()
  expect(config).toContain(`base_url = "${baseURL}/v1"`)
  expect(config).not.toContain('/v1/v1')
  expect(screen.getByRole('button', { name: 'Copy PowerShell' })).toBeVisible()
  expect(
    vi.mocked(http.get).mock.calls.some(([url]) => url.startsWith('/api/token'))
  ).toBe(false)
})

it('only inserts an opted-in key into the clipboard and never into the page or links', async () => {
  const user = userEvent.setup()
  useAuthStore
    .getState()
    .auth.setUser({ id: 12, username: 'demo', role: 1, group: 'default' })
  const fixture = 'sk-guide-fixture-12345'
  const change: GuideKeyPickerRenderer = (apply) => (
    <button type='button' onClick={() => apply(fixture)}>
      Choose fixture key
    </button>
  )
  await renderGuide('claude-code', change)
  await user.click(
    await screen.findByRole('button', { name: 'Choose fixture key' })
  )
  expect(
    screen.getByText('Your key is included only when you copy a configuration.')
  ).toBeVisible()
  expect(document.body).not.toHaveTextContent(fixture)
  expect(document.body.innerHTML).not.toContain(fixture)
  await user.click(
    screen.getByRole('button', { name: 'Copy ~/.claude/settings.json' })
  )
  await waitFor(async () =>
    expect(
      JSON.parse(await navigator.clipboard.readText()).env.ANTHROPIC_AUTH_TOKEN
    ).toBe(fixture)
  )
  expect(document.body.innerHTML).not.toContain(fixture)
  expect(JSON.stringify(window.localStorage)).not.toContain(fixture)
})

it('offers a valid selection when a deep link names an unknown client', async () => {
  await renderGuide('unknown-client')
  expect(
    await screen.findByText(
      'This client guide is unavailable. Choose a client below.'
    )
  ).toBeVisible()
  expect(screen.getByRole('button', { name: /Claude Code/ })).toBeVisible()
})

it('accepts safe custom model IDs without a catalog and clears them on protocol changes', async () => {
  emptyModels = true
  const user = userEvent.setup()
  await renderGuide('openclaw')
  const input = await screen.findByRole('textbox', { name: 'Model' })
  await user.type(input, 'my model')
  expect(input).toHaveAttribute('aria-invalid', 'true')
  expect(screen.getByText('Enter a valid model ID.')).toBeVisible()
  await user.clear(input)
  await user.type(input, 'my-alias.v1')
  const copy = screen.getAllByRole('button', { name: /^Copy / })[0]
  await user.click(copy)
  expect(await navigator.clipboard.readText()).toContain('my-alias.v1')
  await user.selectOptions(
    screen.getByRole('combobox', { name: 'Protocol' }),
    'anthropic'
  )
  expect(screen.getByRole('textbox', { name: 'Model' })).toHaveValue('')
})

it('does not offer a custom model override for an explicitly limited key', async () => {
  emptyModels = true
  useAuthStore
    .getState()
    .auth.setUser({ id: 22, username: 'demo', role: 1, group: 'default' })
  const user = userEvent.setup()
  await renderGuide('cursor', (apply) => (
    <button
      type='button'
      onClick={() =>
        apply('sk-demo-qa', {
          model_limits_enabled: true,
          model_limits: 'allowed-only',
        })
      }
    >
      Use restricted key
    </button>
  ))
  const field = await screen.findByRole('textbox', { name: 'Model' })
  await user.type(field, 'manual-before-select')
  await user.click(screen.getByRole('button', { name: 'Use restricted key' }))
  expect(
    screen.queryByRole('textbox', { name: 'Model' })
  ).not.toBeInTheDocument()
  expect(screen.getByRole('combobox', { name: 'Model' })).toBeDisabled()
  expect(document.body).not.toHaveTextContent('manual-before-select')
})

it('opens the mobile directory on phones but still allows switching to computer guides', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile'
  )
  const user = userEvent.setup()
  await renderGuide()
  expect(await screen.findByRole('button', { name: 'Mobile' })).toHaveAttribute(
    'aria-pressed',
    'true'
  )
  expect(screen.getByRole('button', { name: 'Chatbox' })).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Computer' }))
  expect(screen.getByRole('button', { name: /Claude Code/ })).toBeVisible()
})

it('keeps the illustrated guide local to the page and restores the chosen client filters', async () => {
  const user = userEvent.setup()
  await renderGuide()
  const search = await screen.findByRole('textbox', { name: 'Search clients' })
  expect(document.body).not.toHaveAttribute('data-theme-style')
  expect(
    screen.getByRole('main').closest('[data-slot="client-guide"]')
  ).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Terminal' }))
  await user.type(search, 'claude-code')
  const client = screen.getByRole('button', { name: /Claude Code/ })
  client.focus()
  await user.keyboard('{Enter}')
  expect(
    await screen.findByRole('heading', { name: 'Claude Code' })
  ).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'All clients' }))
  expect(screen.getByRole('textbox', { name: 'Search clients' })).toHaveValue(
    'claude-code'
  )
  expect(screen.getByRole('button', { name: 'Terminal' })).toHaveAttribute(
    'aria-pressed',
    'true'
  )
  expect(screen.getByRole('button', { name: /Claude Code/ })).toHaveFocus()
  expect(document.body).not.toHaveAttribute('data-theme-style')
})

it('compares mobile base URLs and carries the selected line and protocol into the guide', async () => {
  const user = userEvent.setup()
  await renderGuide()
  await user.click(await screen.findByRole('button', { name: 'Mobile' }))
  await screen.findByRole('option', { name: /Test line/ })
  await user.selectOptions(
    screen.getByRole('combobox', { name: 'API address' }),
    baseURL
  )
  await user.click(screen.getByRole('button', { name: 'Gemini' }))
  await user.click(
    screen.getByRole('button', { name: 'Copy Chatbox Base URL' })
  )
  expect(await navigator.clipboard.readText()).toBe(baseURL)
  await user.click(screen.getByRole('button', { name: 'Copy Kelivo Base URL' }))
  expect(await navigator.clipboard.readText()).toBe(`${baseURL}/v1beta`)
  await user.click(screen.getByRole('button', { name: /^Kelivo/ }))
  expect(await screen.findByRole('combobox', { name: 'Protocol' })).toHaveValue(
    'gemini'
  )
  expect(screen.getByRole('combobox', { name: 'API address' })).toHaveValue(
    baseURL
  )
  await user.click(screen.getByRole('button', { name: 'Copy Base URL' }))
  expect(await navigator.clipboard.readText()).toBe(`${baseURL}/v1beta`)
  expect(
    vi.mocked(http.get).mock.calls.some(([url]) => url.startsWith('/api/token'))
  ).toBe(false)
})

it('returns to mobile from a direct mobile guide and clears the search when changing device', async () => {
  const user = userEvent.setup()
  await renderGuide('rikkahub')
  await user.click(await screen.findByRole('button', { name: 'All clients' }))
  expect(screen.getByRole('button', { name: 'Mobile' })).toHaveAttribute(
    'aria-pressed',
    'true'
  )
  await user.type(
    screen.getByRole('textbox', { name: 'Search clients' }),
    'rikkahub'
  )
  await user.click(screen.getByRole('button', { name: 'Computer' }))
  expect(screen.getByRole('textbox', { name: 'Search clients' })).toHaveValue(
    ''
  )
  expect(screen.getByRole('button', { name: /Codex/ })).toBeVisible()
})

it('finds CC Switch by app name and suggests only models in the site list, keeping manual selection possible', async () => {
  extraModels = ['deepseek-local', 'kimi-local', 'MiniMax-team']
  const user = userEvent.setup()
  await renderGuide('cursor')
  await screen.findByRole('option', { name: 'gpt-example' })
  await user.selectOptions(
    screen.getByRole('combobox', { name: 'Model' }),
    'gpt-example'
  )
  await user.click(screen.getByRole('button', { name: 'All clients' }))
  await user.type(
    await screen.findByRole('textbox', { name: 'Search clients' }),
    'deepseek'
  )
  await user.click(screen.getByRole('button', { name: /CC Switch/ }))
  const target = await screen.findByRole('combobox', { name: 'Target app' })
  await screen.findByRole('option', { name: /deepseek-local/ })
  const model = screen.getByRole('combobox', { name: 'Model' })
  expect(target).toHaveValue('dsh')
  expect(model).toHaveValue('deepseek-local')
  const protocol = screen.getByRole('combobox', { name: 'Protocol' })
  expect(within(protocol).queryByRole('option', { name: 'Gemini' })).toBeNull()
  await user.selectOptions(protocol, 'openai-response')
  expect(model).toHaveValue('gpt-example')
  expect(
    within(model).queryByRole('option', { name: 'deepseek-local' })
  ).toBeNull()
  await user.selectOptions(protocol, 'openai')
  expect(model).toHaveValue('deepseek-local')
  await user.selectOptions(target, 'kimi')
  expect(
    within(protocol).getByRole('option', { name: 'Gemini' })
  ).toBeInTheDocument()
  expect(model).toHaveValue('kimi-local')
  await user.selectOptions(target, 'mcode')
  expect(model).toHaveValue('MiniMax-team')
  await user.selectOptions(model, 'gpt-example')
  expect(model).toHaveValue('gpt-example')
  await user.selectOptions(target, 'agy')
  expect(
    within(protocol).queryByRole('option', { name: 'Anthropic' })
  ).toBeNull()
  expect(screen.getByRole('combobox', { name: 'Protocol' })).toHaveValue(
    'gemini'
  )
  expect(screen.getByRole('textbox', { name: 'Model' })).toHaveValue('')
  expect(document.body).not.toHaveTextContent('MiniMax-team')
  await user.selectOptions(target, 'mcode')
  const restoredModel = screen.getByRole('combobox', { name: 'Model' })
  expect(restoredModel).toHaveValue('gpt-example')
  await user.selectOptions(target, 'dsh')
  expect(restoredModel).toHaveValue('deepseek-local')
})

it('opens Pi directly when the search also matches Oh My Pi', async () => {
  const user = userEvent.setup()
  await renderGuide()
  await user.type(
    await screen.findByRole('textbox', { name: 'Search clients' }),
    'Pi'
  )
  await user.click(screen.getByRole('button', { name: 'CC Switch' }))
  expect(
    await screen.findByRole('combobox', { name: 'Target app' })
  ).toHaveValue('pi')
})

it('explains common connection errors on demand without submitting a test request', async () => {
  const user = userEvent.setup()
  await renderGuide('codex')
  const toggle = await screen.findByRole('button', { name: 'Troubleshooting' })
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await user.click(toggle)
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByText('401')).toBeVisible()
  expect(screen.getByText('404')).toBeVisible()
  expect(
    vi.mocked(http.get).mock.calls.every(([path]) => path.startsWith('/api/'))
  ).toBe(true)
})
