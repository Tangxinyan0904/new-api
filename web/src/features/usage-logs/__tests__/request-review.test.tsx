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
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import { ReviewRequestButton } from '../components/dialogs/request-review-dialog'
import { fetchLogsByCategory } from '../lib/utils'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('only requests the flagged log subset from the root usage log view', async () => {
  const get = vi.spyOn(api, 'get').mockResolvedValue({
    data: { success: true, data: { items: [], total: 0 } },
  })
  for (const access of ['root', 'admin', 'user']) {
    await fetchLogsByCategory({
      logCategory: 'common',
      page: 1,
      pageSize: 20,
      isRoot: access === 'root',
      isAdmin: access !== 'user',
      searchParams: { review: 'flagged', model: 'vision' },
      columnFilters: [],
    })
    const url = new URL(String(get.mock.lastCall?.[0]), 'https://local.example')
    expect(url.searchParams.get('review_status')).toBe(
      access === 'root' ? 'flagged' : null
    )
    expect(url.searchParams.get('model_name')).toBe('vision')
  }
})

it('loads retained content on demand, shows the reason and keeps the raw body separate', async () => {
  const user = userEvent.setup()
  const get = vi.spyOn(api, 'get').mockResolvedValue({
    data: {
      success: true,
      data: {
        record: {
          request_id: 'review-1',
          size: 4096033,
          status: 'flagged',
          media_type: 'application/json',
        },
        reason: 'Example policy violation',
        parts: [
          { index: 0, kind: 'text', text: 'Example user text' },
          {
            index: 1,
            kind: 'image',
            mime: 'image/png',
            name: 'large.png',
            size: 4000000,
          },
          { index: 2, kind: 'image', url: 'https://example.invalid/user.png' },
        ],
        preview: '{"system":"internal","content":"Example user text"}',
        has_more: true,
      },
    },
  })
  const client = new QueryClient()
  render(
    <QueryClientProvider client={client}>
      <ReviewRequestButton id='review-1' status='flagged' />
    </QueryClientProvider>
  )
  expect(get).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'View flagged request' }))
  expect(await screen.findByText('Example policy violation')).toBeVisible()
  expect(screen.getByText('Example user text')).toBeVisible()
  expect(screen.queryByText(/internal/)).not.toBeInTheDocument()
  expect(screen.getByText('large.png')).toBeVisible()
  expect(screen.getByRole('link')).toHaveAttribute(
    'href',
    'https://example.invalid/user.png'
  )
  expect(screen.queryByRole('img')).not.toBeInTheDocument()
  expect(get).toHaveBeenCalledExactlyOnceWith(
    '/api/content-review/requests/review-1',
    expect.anything()
  )
  await user.click(screen.getByRole('tab', { name: 'Request body' }))
  expect(await screen.findByText(/internal/)).toBeVisible()
  expect(screen.getByRole('button', { name: 'Load full body' })).toBeVisible()
  expect(
    screen.getByRole('button', { name: 'Download request body' })
  ).toBeVisible()
  await user.keyboard('{Escape}')
  await waitFor(() =>
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  )
  await waitFor(() =>
    expect(client.getQueryData(['request-review', 'review-1'])).toBeUndefined()
  )
})
