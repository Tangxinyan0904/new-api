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
import userEvent from '@testing-library/user-event'
import { expect, it } from 'vitest'

import { WebPreview, WebPreviewBody, WebPreviewConsole } from '../web-preview'

it('isolates preview scripts even when iframe props are forwarded', () => {
  const props = {
    title: 'Test page',
    sandbox: 'allow-same-origin allow-scripts',
  }
  render(
    <WebPreview defaultUrl='https://example.invalid/preview'>
      <WebPreviewBody {...props} />
    </WebPreview>
  )
  const frame = screen.getByTitle('Test page')
  expect(frame).toHaveAttribute('src', 'https://example.invalid/preview')
  expect(frame).toHaveAttribute(
    'sandbox',
    expect.stringContaining('allow-scripts')
  )
  expect(frame.getAttribute('sandbox')?.split(' ')).not.toContain(
    'allow-same-origin'
  )
  expect(frame).toHaveAttribute('referrerpolicy', 'no-referrer')
})

it('keeps a stricter sandbox when the caller explicitly disallows scripts', () => {
  render(
    <WebPreview>
      <WebPreviewBody sandbox='' />
    </WebPreview>
  )
  expect(screen.getByTitle('Preview')).toHaveAttribute('sandbox', '')
})

it('preserves the same log entry when new entries with the same timestamp are prepended', async () => {
  const user = userEvent.setup()
  const event = {
    level: 'log' as const,
    message: 'Ready',
    timestamp: new Date(0),
  }
  const view = render(
    <WebPreview>
      <WebPreviewConsole logs={[event]} />
    </WebPreview>
  )
  await user.click(screen.getByRole('button', { name: 'Console' }))
  const ready = await screen.findByText('Ready')
  const note = { ...event, message: 'Info' }
  view.rerender(
    <WebPreview>
      <WebPreviewConsole logs={[note, note, event]} />
    </WebPreview>
  )
  expect(screen.getAllByText('Info')).toHaveLength(2)
  expect(screen.getByText('Ready')).toBe(ready)
})
