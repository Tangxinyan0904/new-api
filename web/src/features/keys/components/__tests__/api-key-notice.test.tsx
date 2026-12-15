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
import { render, screen } from '@testing-library/react'
import { describe, expect, test } from 'vitest'

import { ApiKeyNotice } from '../api-key-notice'

describe('ApiKeyNotice', () => {
  test('hides an empty notice', () => {
    render(<ApiKeyNotice notice={'  \n '} />)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  test('renders configured plain text with line breaks preserved', () => {
    render(
      <ApiKeyNotice notice={'Keep this key private.\nRotate it regularly.'} />
    )
    expect(screen.getByText('API Key Notice')).toHaveClass(
      'text-sm',
      'leading-5'
    )
    const body = screen
      .getByRole('alert')
      .querySelector('[data-slot="alert-description"]')
    expect(body).toHaveClass(
      'max-h-12',
      'overflow-y-auto',
      'text-sm',
      'leading-5',
      'break-words'
    )
    expect(body).not.toHaveClass('whitespace-pre-wrap')
    expect(body).toHaveTextContent('Keep this key private.')
    expect(body).toHaveTextContent('Rotate it regularly.')
    expect(body?.querySelectorAll('br')).toHaveLength(1)
  })

  test('formats Markdown links and inline HTML together in the toolbar', () => {
    render(
      <ApiKeyNotice
        notice={
          '**Important** [Setup guide](/docs?page=agent-setup)\n<span style="color: red">Read first</span>'
        }
      />
    )
    expect(screen.getByText('Important').tagName).toBe('STRONG')
    const link = screen.getByRole('link', { name: 'Setup guide' })
    expect(link).toHaveAttribute('href', '/docs?page=agent-setup')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(screen.getByText('Read first').style.color).toBe('red')
  })

  test('keeps HTML formatting but removes scripts, event handlers and unsafe links', () => {
    const html =
      '<b onclick="alert(1)">Notice</b><script>alert(2)</script><a href="javascript:alert(3)">Unsafe</a>'
    render(<ApiKeyNotice notice={html} />)
    const notice = screen.getByText('Notice')
    expect(notice.tagName).toBe('B')
    expect(notice).not.toHaveAttribute('onclick')
    expect(screen.getByRole('alert').querySelector('script')).toBeNull()
    expect(screen.getByText('Unsafe')).not.toHaveAttribute('href')
  })
})
