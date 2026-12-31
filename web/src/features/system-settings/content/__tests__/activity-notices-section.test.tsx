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
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'

import { api } from '@/lib/api'

import { SettingsPageProvider } from '../../components/settings-page-context'
import { ActivityNoticesSection } from '../activity-notices-section'

function showNotices(value = '{}') {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  })
  client.setQueryData(['activity-center', 42], {})
  const put = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  const user = userEvent.setup()
  const actions = document.createElement('div')
  document.body.append(actions)
  onTestFinished(() => {
    actions.remove()
    client.clear()
  })
  render(
    <QueryClientProvider client={client}>
      <SettingsPageProvider actionsContainer={actions}>
        <ActivityNoticesSection value={value} />
      </SettingsPageProvider>
    </QueryClientProvider>
  )
  const save = screen.getByRole('button', { name: 'Save Changes' })
  return { client, user, put, save }
}

afterEach(() => vi.restoreAllMocks())

it('keeps an unreadable configuration from overwriting the saved notices', () => {
  render(<ActivityNoticesSection value='{"cashback":false}' />)
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Invalid activity notices.'
  )
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
})

it('formats the character count when the interface language changes', async () => {
  const i18n = createInstance()
  await i18n.init({ lng: 'en', fallbackLng: false, resources: {} })
  const client = new QueryClient()
  onTestFinished(() => client.clear())
  const { container } = render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <ActivityNoticesSection value='{"cashback":"🎉"}' />
      </QueryClientProvider>
    </I18nextProvider>
  )
  for (const language of [
    'zhCN',
    'zhTW',
    'fr',
    'ru',
    'vi',
    'ja',
    'en',
    'invalid_locale',
  ]) {
    await act(() => i18n.changeLanguage(language))
    if (language === 'invalid_locale') {
      expect(container).toHaveTextContent(/1 \/ 4\D000/)
    } else if (language === 'fr' || language === 'ru') {
      expect(container).toHaveTextContent(/1 \/ 4\s000/)
    } else {
      expect(container).toHaveTextContent(
        language === 'vi' ? '1 / 4.000' : '1 / 4,000'
      )
    }
  }
})

it('previews safe Markdown and HTML and saves the drafts across activity tabs together', async () => {
  const { client, user, put, save } = showNotices('{"invite":"Keep this"}')
  expect(screen.getByRole('tab', { name: 'Usage cashback' })).toHaveAttribute(
    'aria-selected',
    'true'
  )
  expect(save).toBeDisabled()
  expect(screen.getByText(/do not roll over/)).toBeVisible()
  const source = '**Today only**\n<span onclick="bad()">Details</span>'
  const editor = screen.getByRole('textbox', { name: 'Announcement content' })
  await user.click(editor)
  await user.paste(source)
  expect(screen.getByText('Today only').tagName).toBe('STRONG')
  expect(screen.getByText('Details')).not.toHaveAttribute('onclick')
  await user.click(screen.getByRole('tab', { name: 'Prize wheel' }))
  fireEvent.change(screen.getByRole('textbox'), {
    target: { value: 'Wheel draft' },
  })
  await user.keyboard('{ArrowRight}')
  expect(screen.getByRole('tab', { name: 'Usage cashback' })).toHaveFocus()
  await user.keyboard('{Enter}')
  expect(screen.getByRole('tab', { name: 'Usage cashback' })).toHaveAttribute(
    'aria-selected',
    'true'
  )
  expect(screen.getByRole('textbox')).toHaveValue(source)
  await user.click(save)
  await waitFor(() => expect(save).toBeDisabled())
  expect(put).toHaveBeenCalledTimes(1)
  const [url, setting] = put.mock.calls[0] as [
    string,
    { key: string; value: string },
  ]
  expect(url).toBe('/api/option/')
  expect(setting.key).toBe('console_setting.activity_notices')
  expect(JSON.parse(setting.value)).toEqual({
    wheel: 'Wheel draft',
    cashback: source,
    invite: 'Keep this',
  })
  expect(client.getQueryState(['activity-center', 42])?.isInvalidated).toBe(
    true
  )
})

it('clearing a notice previews the default and keeps the other activities intact', async () => {
  const { user, put, save } = showNotices(
    '{"cashback":"Special","wheel":"Current"}'
  )
  await user.click(
    screen.getByRole('button', { name: 'Restore default rules' })
  )
  expect(screen.getByRole('textbox')).toHaveValue('')
  expect(screen.getByText(/do not roll over/)).toBeVisible()
  expect(put).not.toHaveBeenCalled()
  await waitFor(() => expect(save).toBeEnabled())
  await user.click(save)
  await waitFor(() => expect(put).toHaveBeenCalledTimes(1))
  const [, option] = put.mock.calls[0] as [string, { value: string }]
  const notices = JSON.parse(option.value)
  expect(notices.cashback || '').toBe('')
  expect(notices.wheel).toBe('Current')
})

it('preserves the draft after a failed update and validates Unicode by character', async () => {
  const { user, put, save } = showNotices()
  put.mockResolvedValueOnce({
    data: { success: false, message: 'Cannot save changes' },
  })
  const input = screen.getByRole('textbox')
  const max = '🌙'.repeat(4000)
  fireEvent.change(input, { target: { value: `${max}!` } })
  expect(
    await screen.findByText(/Each activity notice can contain/)
  ).toBeVisible()
  expect(save).toBeDisabled()
  fireEvent.change(input, { target: { value: max } })
  await waitFor(() => expect(save).toBeEnabled())
  await user.click(save)
  await waitFor(() => expect(put).toHaveBeenCalledTimes(1))
  await waitFor(() => expect(save).toBeEnabled())
  expect(input).toHaveValue(max)
  await user.click(save)
  await waitFor(() => expect(save).toBeDisabled())
  expect(put).toHaveBeenCalledTimes(2)
})

it('edits only the invitation poster, previews it and saves all notices once', async () => {
  const { user, put, save } = showNotices(
    '{"wheel":"Keep wheel","invite":"Keep invitation","cashback":"Keep cashback"}'
  )
  expect(
    screen.queryByLabelText('Weekly report slogan')
  ).not.toBeInTheDocument()
  await user.click(screen.getByRole('tab', { name: 'Invite & earn' }))
  const editor = screen.getByRole('textbox', { name: 'Weekly report slogan' })
  expect(editor).toHaveValue('稳定！高速！便宜！\nnikoapi.xyz')
  const copy = 'Fast & reliable\nYour AI studio'
  fireEvent.change(editor, { target: { value: copy } })
  const preview = await screen.findByRole('img', { name: /Weekly report/ })
  expect(preview).toHaveTextContent('Fast & reliable')
  expect(preview).toHaveTextContent('Your AI studio')
  expect(preview).not.toHaveTextContent('nikoapi.xyz')
  await user.click(screen.getByRole('tab', { name: 'Prize wheel' }))
  expect(
    screen.queryByLabelText('Weekly report slogan')
  ).not.toBeInTheDocument()
  await user.click(screen.getByRole('tab', { name: 'Invite & earn' }))
  expect(
    screen.getByRole('textbox', { name: 'Weekly report slogan' })
  ).toHaveValue(copy)
  await user.click(save)
  await waitFor(() => expect(save).toBeDisabled())
  expect(put).toHaveBeenCalledTimes(1)
  const [, option] = put.mock.calls[0] as [string, { value: string }]
  expect(JSON.parse(option.value)).toEqual({
    wheel: 'Keep wheel',
    cashback: 'Keep cashback',
    invite: 'Keep invitation',
    invite_slogan: copy,
  })
})

it('validates both slogan lines, and resets to the built-in slogan independently of the notice', async () => {
  const { user, put, save } = showNotices(
    '{"invite":"Original notice","invite_slogan":"Old campaign"}'
  )
  await user.click(screen.getByRole('tab', { name: 'Invite & earn' }))
  const editor = screen.getByRole('textbox', { name: 'Weekly report slogan' })
  expect(editor).toHaveValue('Old campaign')
  for (const value of ['1\n2\n3', `first\n${'🌟'.repeat(33)}`]) {
    fireEvent.change(editor, { target: { value } })
    expect(
      await screen.findByText(/The slogan can have up to 2 lines/)
    ).toBeVisible()
    expect(save).toBeDisabled()
  }
  fireEvent.change(editor, {
    target: { value: `${'🌟'.repeat(32)}\nYour site` },
  })
  await waitFor(() => expect(save).toBeEnabled())
  await user.click(
    screen.getByRole('button', { name: 'Restore default slogan' })
  )
  expect(editor).toHaveValue('稳定！高速！便宜！\nnikoapi.xyz')
  fireEvent.change(editor, { target: { value: '   ' } })
  await waitFor(() => expect(save).toBeEnabled())
  await user.click(save)
  await waitFor(() => expect(put).toHaveBeenCalledTimes(1))
  await waitFor(() =>
    expect(editor).toHaveValue('稳定！高速！便宜！\nnikoapi.xyz')
  )
  await waitFor(() => expect(save).toBeDisabled())
  const [, option] = put.mock.calls[0] as [string, { value: string }]
  expect(JSON.parse(option.value)).toEqual({
    wheel: '',
    cashback: '',
    invite: 'Original notice',
  })
  expect(editor).toHaveValue('稳定！高速！便宜！\nnikoapi.xyz')
})
