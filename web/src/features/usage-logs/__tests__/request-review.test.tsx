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

function showReview(response: unknown) {
  const user = userEvent.setup()
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const data = {
    record: {
      request_id: 'req',
      status: 'stored',
      size: 100,
      media_type: 'application/json',
    },
    preview: '{"input":"test"}',
    parts: [{ kind: 'text', index: 0, text: 'original input' }],
    reason: '',
    has_more: false,
  }
  const get = vi.spyOn(api, 'get').mockImplementation(async (url: string) => {
    if (
      url === '/api/content-review/requests/req/response/body' ||
      url === '/api/content-review/requests/req/archive'
    ) {
      return {
        data: new Blob(['data: example\n\n'], {
          type: 'application/octet-stream',
        }),
      }
    }
    if (url === '/api/content-review/requests/req/response') {
      if (response instanceof Error) throw response
      return { data: { success: true, data: response } }
    }
    return { data: { success: true, data } }
  })
  render(
    <QueryClientProvider client={client}>
      <ReviewRequestButton id='req' status='stored' />
    </QueryClientProvider>
  )
  return { user, client, get }
}

it('shows response fields on demand, downloads the separate stream and forgets it on close', async () => {
  const { user, client, get } = showReview({
    status: 200,
    media_type: 'text/event-stream',
    size: 821,
    partial: false,
    encrypted: false,
    text: 'Example response',
    reasoning: 'Returned reasoning',
    summary: 'Brief summary',
    preview: 'data: example',
    has_more: false,
  })
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:local')
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  let filename = ''
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement
  ) {
    filename = this.download
  })
  await user.click(screen.getByRole('button', { name: 'View request' }))
  expect(await screen.findByText('original input')).toBeVisible()
  expect(get).toHaveBeenCalledTimes(1)
  await user.click(screen.getByRole('tab', { name: 'Model response' }))
  expect(await screen.findByText('Example response')).toBeVisible()
  expect(screen.getByText('Returned reasoning')).toBeVisible()
  expect(screen.getByText('Brief summary')).toBeVisible()
  expect(screen.getByRole('tab', { name: 'Model response' })).toHaveAttribute(
    'aria-selected',
    'true'
  )
  expect(screen.queryByText('data: example')).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Raw response' }))
  expect(await screen.findByText('data: example')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Download response' }))
  await waitFor(() => expect(filename).toBe('req-response.sse'))
  expect(create).toHaveBeenCalledOnce()
  expect(revoke).toHaveBeenCalledWith('blob:local')
  expect(get).toHaveBeenLastCalledWith(
    '/api/content-review/requests/req/response/body',
    expect.anything()
  )
  await user.click(
    screen.getByRole('button', { name: 'Download request and response' })
  )
  await waitFor(() => expect(filename).toBe('req.zip'))
  expect(get).toHaveBeenLastCalledWith(
    '/api/content-review/requests/req/archive',
    expect.anything()
  )
  await user.keyboard('{Escape}')
  await waitFor(() =>
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  )
  await waitFor(() =>
    expect(
      client.getQueryData(['request-review-response', 'req'])
    ).toBeUndefined()
  )
})

it('shows an unavailable state for an older request and still offers its request body', async () => {
  const { user } = showReview(null)
  await user.click(screen.getByRole('button', { name: 'View request' }))
  await user.click(await screen.findByRole('tab', { name: 'Model response' }))
  expect(
    await screen.findByText('No response was retained for this request.')
  ).toBeVisible()
  expect(
    screen.queryByRole('button', { name: 'Download response' })
  ).not.toBeInTheDocument()
  await user.click(screen.getByRole('tab', { name: 'Request body' }))
  expect(
    await screen.findByRole('button', { name: 'Download request body' })
  ).toBeVisible()
})

it('distinguishes encrypted reasoning from returned text and warns about a cut stream', async () => {
  const { user } = showReview({
    status: 200,
    media_type: 'text/event-stream',
    size: 8,
    partial: true,
    encrypted: true,
    text: 'visible',
    reasoning: '',
    summary: '',
    preview: '',
    has_more: false,
  })
  await user.click(screen.getByRole('button', { name: 'View request' }))
  await user.click(await screen.findByRole('tab', { name: 'Model response' }))
  expect(await screen.findByText('visible')).toBeVisible()
  expect(screen.getByText(/only encrypted reasoning/i)).toBeVisible()
  expect(screen.getByText(/incomplete/i)).toBeVisible()
})

it('shows retry when the response expires after the original request was opened', async () => {
  const { user } = showReview(new Error('expired'))
  await user.click(screen.getByRole('button', { name: 'View request' }))
  await user.click(await screen.findByRole('tab', { name: 'Model response' }))
  expect(
    await screen.findByText('This response is unavailable or has expired.')
  ).toBeVisible()
  expect(
    screen.queryByRole('button', { name: 'Download response' })
  ).not.toBeInTheDocument()
})
