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
import { afterEach, describe, expect, test, vi } from 'vitest'

import { api } from '@/lib/api'

import { ApiKeyNoticeSettings } from '../api-key-notice-settings'

function renderSettings(value: string) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ApiKeyNoticeSettings value={value} />
    </QueryClientProvider>
  )
  return screen.getByRole('textbox', { name: 'API Key Notice' })
}

afterEach(() => vi.restoreAllMocks())

describe('ApiKeyNoticeSettings', () => {
  test('shows the same Markdown and HTML guidance as announcements', () => {
    const editor = renderSettings('Short operational notice')
    expect(editor).toHaveAccessibleDescription(
      'Displayed beside the API key filters. Maximum 500 characters. Supports Markdown and HTML.'
    )
    expect(editor).toHaveAttribute(
      'placeholder',
      'Enter announcement content (supports Markdown/HTML)'
    )
    expect(editor).toHaveValue('Short operational notice')
    expect(screen.getByText('24 / 500')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Save Settings' })).toBeDisabled()
  })

  test('saves the original Markdown and HTML without rendering or escaping the editor source', async () => {
    const put = vi
      .spyOn(api, 'put')
      .mockResolvedValue({ data: { success: true } })
    const user = userEvent.setup()
    const editor = renderSettings('')
    const source = '**Important**\n<a href="/docs">Guide</a>'
    await user.click(editor)
    await user.paste(source)
    expect(editor).toHaveValue(source)
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    const save = screen.getByRole('button', { name: 'Save Settings' })
    await user.click(save)
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith('/api/option/', {
        key: 'console_setting.api_key_notice',
        value: source,
      })
    )
    await waitFor(() => expect(save).toBeDisabled())
  })

  test('counts and limits supplementary Unicode characters consistently with the API', async () => {
    const user = userEvent.setup()
    const editor = renderSettings('🔐🔐')
    expect(screen.getByText('2 / 500')).toBeVisible()
    await user.clear(editor)
    await user.paste('🔐'.repeat(501))
    expect(editor).toHaveValue('🔐'.repeat(500))
    expect(screen.getByText('500 / 500')).toBeVisible()
  })
})
