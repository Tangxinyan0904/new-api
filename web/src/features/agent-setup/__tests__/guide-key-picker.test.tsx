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
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { fetchTokenKey, getApiKey, getApiKeys } from '@/features/keys/api'
import type { ApiKey } from '@/features/keys/types'
import { useAuthStore } from '@/stores/auth-store'

import { GuideKeyPicker } from '../guide-key-picker'

vi.mock('@/features/keys/api', () => ({
  getApiKeys: vi.fn(),
  getApiKey: vi.fn(),
  fetchTokenKey: vi.fn(),
}))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: { name: string }) =>
      key.replace('{{name}}', params?.name ?? ''),
  }),
}))

const token: ApiKey = {
  id: 37,
  name: 'Project key',
  status: 1,
  group: 'work',
  key: 'demo********mask',
  remain_quota: 25,
  used_quota: 0,
  today_quota: 0,
  unlimited_quota: false,
  expired_time: -1,
  created_time: 0,
  accessed_time: 0,
  auto_groups: [],
  cross_group_retry: false,
  model_limits_enabled: true,
  model_limits: 'example-model',
  allow_ips: '',
  allow_user_quota_query: false,
}
const fakeCredential = 'syntheticcredentialforuitest'
const page = (items: ApiKey[], n = 1, total = items.length) => ({
  success: true,
  data: { items, page: n, page_size: 10, total },
})
beforeEach(() => {
  vi.resetAllMocks()
  useAuthStore.getState().auth.setUser({ id: 18, username: 'qa', role: 1 })
  vi.mocked(getApiKeys).mockResolvedValue(page([token]))
  vi.mocked(getApiKey).mockResolvedValue({ success: true, data: token })
  vi.mocked(fetchTokenKey).mockResolvedValue({
    success: true,
    data: { key: fakeCredential },
  })
})
afterEach(() => {
  cleanup()
  useAuthStore.getState().auth.reset()
})

it('lists on demand, applies only an explicitly confirmed key and keeps the secret out of the DOM', async () => {
  const onChange = vi.fn()
  const user = userEvent.setup()
  render(<GuideKeyPicker onChange={onChange} />)
  expect(getApiKeys).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Choose an API key' }))
  await user.selectOptions(
    await screen.findByRole('combobox'),
    String(token.id)
  )
  expect(fetchTokenKey).not.toHaveBeenCalled()
  await user.click(
    screen.getByRole('button', { name: 'Use this key when copying' })
  )
  await waitFor(() =>
    expect(onChange).toHaveBeenCalledWith(`sk-${fakeCredential}`, {
      group: 'work',
      model_limits_enabled: true,
      model_limits: 'example-model',
      auto_groups: [],
    })
  )
  expect(document.body.innerHTML).not.toContain(fakeCredential)
  await user.click(screen.getByRole('button', { name: 'Use a placeholder' }))
  expect(onChange).toHaveBeenLastCalledWith('')
})

it('filters expired, disabled and exhausted keys, paginates empty pages and rechecks eligibility before fetching a secret', async () => {
  const user = userEvent.setup()
  vi.mocked(getApiKeys)
    .mockResolvedValueOnce(
      page(
        [
          { ...token, id: 1, status: 2 },
          { ...token, id: 2, expired_time: 1 },
          { ...token, id: 3, remain_quota: 0 },
        ],
        1,
        11
      )
    )
    .mockResolvedValueOnce(page([token], 2, 11))
  vi.mocked(getApiKey).mockResolvedValueOnce({
    success: true,
    data: { ...token, status: 2 },
  })
  render(<GuideKeyPicker onChange={vi.fn()} />)
  await user.click(screen.getByRole('button', { name: 'Choose an API key' }))
  expect(
    await screen.findByText('No eligible keys on this page.')
  ).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Next' }))
  expect(getApiKeys).toHaveBeenLastCalledWith({ p: 2, size: 10 })
  await user.selectOptions(
    await screen.findByRole('combobox'),
    String(token.id)
  )
  await user.click(
    screen.getByRole('button', { name: 'Use this key when copying' })
  )
  expect(
    await screen.findByText('Key unavailable. Choose another key or try again.')
  ).toBeVisible()
  expect(fetchTokenKey).not.toHaveBeenCalled()
})

it.each(['cancel', 'account change', 'unmount'])(
  'discards an in-flight secret after %s',
  async (event) => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    let resolve!: (value: Awaited<ReturnType<typeof fetchTokenKey>>) => void
    vi.mocked(fetchTokenKey).mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done
        })
    )
    const view = render(<GuideKeyPicker onChange={onChange} />)
    await user.click(screen.getByRole('button', { name: 'Choose an API key' }))
    await user.selectOptions(
      await screen.findByRole('combobox'),
      String(token.id)
    )
    await user.click(
      screen.getByRole('button', { name: 'Use this key when copying' })
    )
    await waitFor(() => expect(fetchTokenKey).toHaveBeenCalledTimes(1))
    if (event === 'cancel') {
      await user.click(screen.getByRole('button', { name: 'Cancel' }))
    }
    if (event === 'account change') {
      act(() =>
        useAuthStore
          .getState()
          .auth.setUser({ id: 19, username: 'second', role: 1 })
      )
    }
    if (event === 'unmount') view.unmount()
    await act(async () =>
      resolve({ success: true, data: { key: fakeCredential } })
    )
    expect(
      onChange.mock.calls.some(([value]) => value.includes(fakeCredential))
    ).toBe(false)
  }
)

it('clears an applied key when it expires without leaving the guide', async () => {
  vi.useFakeTimers()
  try {
    const onChange = vi.fn()
    const expiring = {
      ...token,
      expired_time: Math.floor(Date.now() / 1000) + 60,
    }
    vi.mocked(getApiKeys).mockResolvedValueOnce(page([expiring]))
    vi.mocked(getApiKey).mockResolvedValueOnce({
      success: true,
      data: expiring,
    })
    render(<GuideKeyPicker onChange={onChange} />)
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'Choose an API key' }))
    )
    fireEvent.change(screen.getByRole('combobox'), {
      target: { value: String(token.id) },
    })
    await act(async () =>
      fireEvent.click(
        screen.getByRole('button', { name: 'Use this key when copying' })
      )
    )
    expect(
      screen.getByRole('button', { name: 'Use a placeholder' })
    ).toBeVisible()
    act(() => vi.advanceTimersByTime(60_000))
    expect(onChange).toHaveBeenLastCalledWith('')
    expect(
      screen.getByRole('button', { name: 'Choose an API key' })
    ).toBeVisible()
  } finally {
    vi.useRealTimers()
  }
})
