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
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import { WheelActivity } from '..'
import type { DrawRequest, WheelDraw, WheelState } from '../api'

const clients: QueryClient[] = []
afterEach(() => {
  clients.splice(0).forEach((client) => client.clear())
  sessionStorage.clear()
  vi.restoreAllMocks()
})
function state(overrides: Partial<WheelState> = {}): WheelState {
  return {
    enabled: true,
    spins: 10,
    progress_usd: 12.5,
    threshold_usd: 50,
    prizes: [
      { amount_usd: 0.000002, weight: 1 },
      { amount_usd: 1, weight: 3 },
    ],
    history: [],
    ...overrides,
  }
}
function showWheel() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  clients.push(client)
  return render(
    <QueryClientProvider client={client}>
      <WheelActivity userId={34} />
    </QueryClientProvider>
  )
}

it('renders the server balance, precise prize values, odds, and qualifying top-up progress', async () => {
  vi.spyOn(api, 'get').mockResolvedValue({
    data: { success: true, data: state() },
  })
  showWheel()
  expect(await screen.findByRole('img', { name: 'Prize wheel' })).toBeVisible()
  expect(
    screen.getByRole('progressbar', { name: 'Online top-up progress' })
  ).toHaveAttribute('aria-valuenow', '12.5')
  expect(screen.getByText('Top up $37.5 more to earn one spin.')).toBeVisible()
  expect(screen.getByText('25%')).toBeVisible()
  expect(screen.getAllByText('$0.000002').length).toBeGreaterThan(0)
  const batch = screen.getByRole('button', { name: 'Draw ×10' })
  expect(batch).toBeEnabled()
  expect(batch.parentElement).toHaveClass('grid-cols-3')
  expect(screen.getByRole('button', { name: 'Draw ×20' })).toBeDisabled()
})

it('keeps very small prize sectors readable in the legend instead of overlapping labels on the wheel', async () => {
  vi.spyOn(api, 'get').mockResolvedValue({
    data: {
      success: true,
      data: state({
        prizes: [
          { amount_usd: 0.123456, weight: 1 },
          { amount_usd: 2, weight: 999 },
        ],
      }),
    },
  })
  showWheel()
  const wheel = await screen.findByRole('img', { name: 'Prize wheel' })
  expect(within(wheel).queryByText('$0.123456')).toBeNull()
  expect(within(wheel).getByText('$2')).toBeVisible()
  expect(screen.getByText('$0.123456')).toBeVisible()
  expect(screen.getByText('0.1%')).toBeVisible()
})
it('recovers an uncertain batch after remount using the same request, even with zero spins remaining', async () => {
  let current = state()
  vi.spyOn(api, 'get').mockImplementation(async (path) => ({
    data: {
      success: true,
      data: path.endsWith('/self') ? { id: 34, quota: 4 } : current,
    },
  }))
  const post = vi
    .spyOn(api, 'post')
    .mockRejectedValueOnce(new Error('Interrupted'))
    .mockImplementationOnce(async (_, data) => {
      const request = data as DrawRequest
      const record: WheelDraw = {
        id: 1,
        ...request,
        created_at: 1700000000,
        rewards: [0.000002, ...Array<number>(9).fill(0)],
        total_usd: 0.000002,
      }
      current = state({ spins: 0, history: [record] })
      return { data: { success: true, data: record } }
    })
  const first = showWheel()
  fireEvent.click(await screen.findByRole('button', { name: 'Draw ×10' }))
  expect(
    await screen.findByRole('button', { name: 'Retry draw ×10' })
  ).toBeEnabled()
  const request = post.mock.calls[0]?.[1] as DrawRequest
  expect(request.count).toBe(10)
  expect(request.request_id).toMatch(/^[\da-f-]{36}$/i)
  first.unmount()
  current = state({ spins: 0 })
  showWheel()
  fireEvent.click(await screen.findByRole('button', { name: 'Retry draw ×10' }))
  expect(
    await screen.findByRole('heading', { name: 'Draw result' })
  ).toBeVisible()
  expect(post.mock.calls[1]).toEqual(['/api/user/wheel/draw', request])
  const result = screen.getByRole('region', { name: 'Draw result' })
  expect(within(result).getAllByRole('listitem')).toHaveLength(10)
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Draw ×1' })).toBeDisabled()
  )
  expect(sessionStorage.getItem('wheel-draw:34')).toBeNull()
})
it('does not spend a spin when the feature is disabled or the prize pool is empty', async () => {
  vi.spyOn(api, 'get').mockResolvedValue({
    data: { success: true, data: state({ prizes: [], enabled: false }) },
  })
  showWheel()
  expect(
    await screen.findByText('The prize wheel is currently unavailable.')
  ).toBeVisible()
  expect(
    screen.queryByRole('button', { name: /Draw ×/ })
  ).not.toBeInTheDocument()
  expect(screen.getByText('No draws yet')).toBeVisible()
})

it('restores a confirmed draw from history without another debit', async () => {
  const request: DrawRequest = {
    count: 1,
    request_id: '155036d1-3285-4cbe-8908-b2877117197c',
  }
  const record: WheelDraw = {
    ...request,
    id: 1,
    rewards: [0.000002],
    total_usd: 0.000002,
    created_at: 1700000000,
  }
  sessionStorage.setItem('wheel-draw:34', JSON.stringify(request))
  const post = vi.spyOn(api, 'post')
  vi.spyOn(api, 'get').mockResolvedValue({
    data: { success: true, data: state({ spins: 0, history: [record] }) },
  })
  showWheel()
  expect(
    await screen.findByRole('heading', { name: 'Draw result' })
  ).toBeVisible()
  expect(sessionStorage.getItem('wheel-draw:34')).toBeNull()
  expect(post).not.toHaveBeenCalled()
})

it('releases a definitively rejected request and shows the server reason', async () => {
  vi.spyOn(api, 'get').mockResolvedValue({
    data: { success: true, data: state() },
  })
  vi.spyOn(api, 'post').mockResolvedValue({
    data: {
      success: false,
      message_key: 'Not enough spins.',
      message: 'Not enough spins.',
    },
  })
  showWheel()
  fireEvent.click(await screen.findByRole('button', { name: 'Draw ×10' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Not enough spins.'
  )
  expect(
    screen.queryByRole('button', { name: /Retry draw/ })
  ).not.toBeInTheDocument()
  expect(sessionStorage.getItem('wheel-draw:34')).toBeNull()
})
