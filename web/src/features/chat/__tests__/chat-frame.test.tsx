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
  createRootRoute,
  createRouter,
  createRoute,
  createMemoryHistory,
  RouterProvider,
} from '@tanstack/react-router'
import { render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { STATUS_QUERY_KEY } from '@/lib/status-query'
import { Route as ChatRoute } from '@/routes/_authenticated/chat/$chatId'
import { useAuthStore } from '@/stores/auth-store'

const client = new QueryClient({
  defaultOptions: { queries: { retry: false } },
})

afterEach(() => {
  client.clear()
  useAuthStore.setState(useAuthStore.getInitialState(), true)
  vi.restoreAllMocks()
})

async function openChat(template: string) {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  useAuthStore.getState().auth.setUser({ id: 7, username: 'demo', role: 1 })
  client.setQueryData(STATUS_QUERY_KEY, { chats: [{ Demo: template }] })
  client.setQueryData(['chat-active-key', 7], 'test-key')
  const root = createRootRoute()
  const auth = createRoute({ getParentRoute: () => root, id: '_authenticated' })
  const chat = createRoute({
    getParentRoute: () => auth,
    path: 'chat/$chatId',
    component: ChatRoute.options.component,
  })
  const router = createRouter({
    routeTree: root.addChildren([auth.addChildren([chat])]),
    history: createMemoryHistory({ initialEntries: ['/chat/0'] }),
  })
  await router.load()
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
  return screen.findByTitle('Chat preset: Demo')
}

it('isolates the embedded chat and provides a separate tab for sites that need storage or media access', async () => {
  const url = 'https://chat.example.invalid/client'
  const frame = await openChat(url)
  expect(frame).toHaveAttribute('src', url)
  expect(frame).toHaveAttribute(
    'sandbox',
    expect.stringContaining('allow-scripts')
  )
  expect(frame.getAttribute('sandbox')?.split(' ')).not.toContain(
    'allow-same-origin'
  )
  expect(frame).toHaveAttribute('referrerpolicy', 'no-referrer')
  const link = screen.getByRole('link', { name: 'Open in new tab' })
  expect(link).toHaveAttribute('href', url)
  expect(link).toHaveAttribute('target', '_blank')
  expect(link).toHaveAttribute('rel', 'noopener noreferrer')
})

it('does not put the API key or its settings in a new tab address', async () => {
  const frame = await openChat(
    'https://chat.example.invalid/setup?apiKey={key}'
  )
  expect(frame).toHaveAttribute(
    'src',
    'https://chat.example.invalid/setup?apiKey=sk-test-key'
  )
  const link = screen.getByRole('link', {
    name: 'Open chat site without API key',
  })
  expect(link).toHaveAttribute('href', 'https://chat.example.invalid')
})
