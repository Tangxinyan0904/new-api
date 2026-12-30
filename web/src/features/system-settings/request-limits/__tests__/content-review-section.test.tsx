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
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import { SettingsPageProvider } from '../../components/settings-page-context'
import type { ReviewSettings } from '../content-review-api'
import { ContentReviewSection } from '../content-review-section'

vi.mock('@/features/pricing/hooks/use-pricing-data', () => ({
  usePricingData: () => ({
    models: [
      { model_name: 'gpt-a', enable_groups: ['fast'] },
      { model_name: 'gpt-b', enable_groups: ['pro'] },
      { model_name: 'claude-a', enable_groups: ['fast', 'pro'] },
      { model_name: 'gemini-z', enable_groups: ['fast'] },
      { model_name: 'deepseek-v3', enable_groups: ['basic'] },
    ],
    isLoading: false,
    error: null,
  }),
}))

const saved: ReviewSettings = {
  enabled: false,
  scope: 'all',
  model_scope: 'all',
  selected_models: [],
  user_id: 0,
  retention_days: 1,
  ai_enabled: false,
  base_url: '',
  model: '',
  instructions: '',
  has_api_key: false,
}

function renderSettings(initial = saved) {
  const actions = document.body.appendChild(document.createElement('div'))
  const get = vi
    .spyOn(api, 'get')
    .mockResolvedValueOnce({ data: { success: true, data: initial } })
    .mockResolvedValueOnce({
      data: {
        success: true,
        data: { records: 2, stored_bytes: 1234000, saved_bytes: 2048 },
      },
    })
    .mockResolvedValue({
      data: {
        success: true,
        data: {
          items: [{ id: 91, username: 'review-user', display_name: 'Sample' }],
        },
      },
    })
  const put = vi.spyOn(api, 'put').mockImplementation(
    async (_path, data) =>
      ({
        data: {
          success: true,
          data: { ...initial, ...(data as ReviewSettings), has_api_key: true },
        },
      }) as Awaited<ReturnType<typeof api.put>>
  )
  const post = vi.spyOn(api, 'post').mockResolvedValue({
    data: { success: true, data: ['vision-alpha', 'vision-beta'] },
  })
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <SettingsPageProvider actionsContainer={actions}>
        <ContentReviewSection />
      </SettingsPageProvider>
    </QueryClientProvider>
  )
  return { get, put, post, client, user: userEvent.setup() }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('requires an account for single-user retention and saves the chosen vision model once', async () => {
  const { user, get, post, put, client } = renderSettings()
  const save = await screen.findByRole('button', { name: 'Save Changes' })
  expect(save).toBeDisabled()
  expect(screen.queryByLabelText('Review API URL')).not.toBeInTheDocument()
  await user.click(screen.getByRole('switch', { name: 'Retain API requests' }))
  await user.click(screen.getByRole('radio', { name: 'One user' }))
  await user.click(save)
  expect(
    await screen.findByText('Select a user to review.')
  ).toBeInTheDocument()
  expect(put).not.toHaveBeenCalled()
  await user.type(
    screen.getByPlaceholderText('Search users by username or ID'),
    'review-user'
  )
  await user.click(await screen.findByRole('option', { name: /review-user/ }))
  expect(get).toHaveBeenCalledWith(
    '/api/user/search',
    expect.objectContaining({
      params: expect.objectContaining({ keyword: 'review-user' }),
    })
  )
  const days = screen.getByLabelText('Retention period (days)')
  await user.clear(days)
  await user.type(days, '7')
  await user.click(
    screen.getByRole('switch', { name: 'Automatic AI review after requests' })
  )
  await user.type(
    screen.getByLabelText('Review API URL'),
    'https://review.example/v1'
  )
  await user.type(screen.getByLabelText('API Key'), 'test-key')
  await user.click(screen.getByRole('button', { name: 'Fetch models' }))
  await waitFor(() =>
    expect(post).toHaveBeenCalledWith(
      '/api/content-review/models',
      {
        api_key: 'test-key',
        base_url: 'https://review.example/v1',
        clear_key: false,
      },
      expect.anything()
    )
  )
  await user.click(
    screen.getByPlaceholderText('Enter or select a vision model')
  )
  await user.click(await screen.findByText('vision-beta'))
  await user.type(screen.getByLabelText('Review rules'), 'sample')
  await user.click(save)
  await waitFor(() =>
    expect(put).toHaveBeenCalledExactlyOnceWith(
      '/api/content-review/settings',
      {
        enabled: true,
        scope: 'user',
        model_scope: 'all',
        selected_models: [],
        user_id: 91,
        retention_days: 7,
        ai_enabled: true,
        base_url: 'https://review.example/v1',
        model: 'vision-beta',
        api_key: 'test-key',
        clear_key: false,
        instructions: 'sample',
      },
      expect.anything()
    )
  )
  await waitFor(() => expect(screen.getByLabelText('API Key')).toHaveValue(''))
  expect(save).toBeDisabled()
  for (const mutation of client.getMutationCache().getAll()) {
    expect(mutation.state.variables).toBeUndefined()
  }
})

it('supports manual model entry and drops an unsaved key when the destination changes', async () => {
  const { user, post, put } = renderSettings({
    ...saved,
    enabled: true,
    ai_enabled: true,
    base_url: 'https://first.example/v1',
    model: 'old',
    has_api_key: true,
  })
  const key = await screen.findByPlaceholderText(
    'Leave blank to keep the saved key'
  )
  expect(key).toHaveValue('')
  await user.type(key, 'do-not-reuse')
  const url = screen.getByLabelText('Review API URL')
  await user.clear(url)
  await user.type(url, 'https://other.example/v1')
  expect(key).toHaveValue('')
  const model = screen.getByPlaceholderText('Enter or select a vision model')
  await user.clear(model)
  await user.type(model, 'manual-vision')
  await user.tab()
  await user.click(screen.getByRole('button', { name: 'Save Changes' }))
  await waitFor(() =>
    expect(put).toHaveBeenCalledWith(
      '/api/content-review/settings',
      expect.objectContaining({
        model: 'manual-vision',
        api_key: '',
        base_url: 'https://other.example/v1',
      }),
      expect.anything()
    )
  )
  expect(post).not.toHaveBeenCalled()
})

it('requires confirmation and refreshes archive usage without submitting the settings form', async () => {
  const { user, get, post, put } = renderSettings()
  expect(await screen.findByText('1.2 MB')).toBeVisible()
  expect(screen.getByText('2 retained requests')).toBeVisible()
  expect(screen.getByText(/Saved .*KB by sharing history/)).toBeVisible()
  const button = screen.getByRole('button', { name: 'Clear retained requests' })
  await user.click(button)
  await user.click(
    within(screen.getByRole('alertdialog')).getByRole('button', {
      name: 'Cancel',
    })
  )
  expect(post).not.toHaveBeenCalled()
  const task = { task_id: 'cleanup-test', status: 'pending' }
  post.mockResolvedValueOnce({ data: { success: true, data: task } })
  get.mockResolvedValueOnce({
    data: {
      success: true,
      data: {
        records: 0,
        stored_bytes: 0,
        task: { ...task, status: 'succeeded' },
      },
    },
  })
  await user.click(button)
  const alert = screen.getByRole('alertdialog')
  expect(
    within(alert).getByText(/usage logs, settings and new requests/i)
  ).toBeVisible()
  await user.click(
    within(alert).getByRole('button', { name: 'Clear retained requests' })
  )
  expect(await screen.findByText('0 retained requests')).toBeVisible()
  expect(screen.queryByText(/by sharing history/)).not.toBeInTheDocument()
  expect(button).toBeDisabled()
  expect(post).toHaveBeenCalledExactlyOnceWith(
    '/api/content-review/storage/clear',
    { confirmed: true },
    expect.anything()
  )
  expect(put).not.toHaveBeenCalled()
})

it('filters the catalog while preserving selections across categories and refuses an empty scope', async () => {
  const { user, put } = renderSettings({ ...saved, enabled: true })
  await user.click(
    await screen.findByRole('radio', { name: 'Specific models' })
  )
  const save = screen.getByRole('button', { name: 'Save Changes' })
  await user.click(save)
  expect(await screen.findByText('Select at least one model.')).toBeVisible()
  expect(put).not.toHaveBeenCalled()
  await user.click(screen.getByRole('radio', { name: /GPT 2/ }))
  const input = screen.getByPlaceholderText('Search models...')
  await user.click(input)
  expect(await screen.findByRole('option', { name: 'gpt-b' })).toBeVisible()
  expect(
    screen.queryByRole('option', { name: 'claude-a' })
  ).not.toBeInTheDocument()
  await user.click(screen.getByRole('option', { name: 'gpt-a' }))
  await user.keyboard('{Escape}')
  await user.click(screen.getByRole('radio', { name: /Claude 1/ }))
  await user.click(input)
  await user.click(await screen.findByRole('option', { name: 'claude-a' }))
  await user.keyboard('{Escape}')
  await user.click(save)
  await waitFor(() =>
    expect(put).toHaveBeenCalledWith(
      '/api/content-review/settings',
      expect.objectContaining({
        model_scope: 'selected',
        selected_models: ['gpt-a', 'claude-a'],
        scope: 'all',
      }),
      expect.anything()
    )
  )
})
