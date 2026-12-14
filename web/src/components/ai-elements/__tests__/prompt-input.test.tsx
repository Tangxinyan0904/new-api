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
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import {
  PromptInput,
  PromptInputAttachments,
  PromptInputProvider,
  PromptInputSubmit,
  PromptInputTextarea,
} from '../prompt-input'

const files = new Map<string, Blob>()

beforeEach(() => {
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL(file: File) {
        const url = `blob:${file.name}`
        files.set(url, file)
        return url
      }
      static revokeObjectURL(url: string) {
        files.delete(url)
      }
    }
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const file = files.get(url)
      if (!file) throw new Error('File is no longer available')
      return { ok: true, blob: async () => file }
    })
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  files.clear()
})

function renderInput(withProvider = false, maxFiles?: number) {
  const user = userEvent.setup()
  const onSubmit = vi.fn()
  const onError = vi.fn()
  const input = (
    <PromptInput
      multiple
      maxFiles={maxFiles}
      onSubmit={onSubmit}
      onError={onError}
    >
      <PromptInputAttachments>
        {(file) => <span>{file.filename}</span>}
      </PromptInputAttachments>
      <PromptInputTextarea />
      <PromptInputSubmit />
    </PromptInput>
  )
  const view = render(
    withProvider ? <PromptInputProvider>{input}</PromptInputProvider> : input
  )
  return {
    user,
    onSubmit,
    onError,
    view,
    upload: screen.getByLabelText('Upload files'),
    submit: screen.getByRole('button', { name: 'Submit' }),
    field: screen.getByRole('textbox'),
  }
}

it.each([false, true])(
  'keeps both attachments usable when a second file is added, provider=%s',
  async (withProvider) => {
    const { user, upload, submit, onSubmit } = renderInput(withProvider)
    await user.upload(
      upload,
      new File(['one'], 'a.txt', { type: 'text/plain' })
    )
    await user.upload(
      upload,
      new File(['two'], 'b.txt', { type: 'text/plain' })
    )
    expect(files.size).toBe(2)
    await user.click(submit)
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(onSubmit.mock.calls[0][0].files).toEqual([
      {
        type: 'file',
        filename: 'a.txt',
        mediaType: 'text/plain',
        url: 'data:text/plain;base64,b25l',
      },
      {
        type: 'file',
        filename: 'b.txt',
        mediaType: 'text/plain',
        url: 'data:text/plain;base64,dHdv',
      },
    ])
    expect(screen.queryByText('a.txt')).not.toBeInTheDocument()
    expect(files.size).toBe(0)
  }
)

it('keeps the draft and attachments available for retry when reading a file fails', async () => {
  const { user, upload, submit, field, onSubmit, onError } = renderInput()
  await user.type(field, 'try again')
  await user.upload(upload, new File(['demo'], 'note.txt'))
  vi.mocked(fetch).mockRejectedValueOnce(new Error('unavailable'))
  await user.click(submit)
  await waitFor(() =>
    expect(onError).toHaveBeenCalledWith({
      code: 'file_read',
      message: 'Could not read the attachment. Please try again.',
    })
  )
  expect(onSubmit).not.toHaveBeenCalled()
  expect(field).toHaveValue('try again')
  expect(screen.getByText('note.txt')).toBeVisible()
  await user.click(submit)
  await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
  expect(onSubmit.mock.calls[0][0].text).toBe('try again')
  expect(field).toHaveValue('')
})

it('releases only accepted attachments when removing the last file and closing the draft', async () => {
  const { user, upload, field, onError, view } = renderInput(false, 2)
  await user.upload(upload, [
    new File(['a'], 'one'),
    new File(['b'], 'two'),
    new File(['c'], 'three'),
  ])
  expect(onError).toHaveBeenCalledWith(
    expect.objectContaining({ code: 'max_files' })
  )
  expect(screen.queryByText('three')).not.toBeInTheDocument()
  await user.click(field)
  await user.keyboard('{Backspace}')
  expect(screen.getByText('one')).toBeVisible()
  expect(screen.queryByText('two')).not.toBeInTheDocument()
  expect(files.size).toBe(1)
  view.unmount()
  expect(files.size).toBe(0)
})

it.each([false, true])(
  'does not discard newer input when an earlier submission finishes, provider=%s',
  async (withProvider) => {
    const { user, field, submit, onSubmit, upload } = renderInput(withProvider)
    let finish!: () => void
    const result = new Promise<void>((resolve) => {
      finish = resolve
    })
    onSubmit.mockReturnValueOnce(result)
    await user.type(field, 'draft')
    await user.click(submit)
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    await user.clear(field)
    await user.type(field, 'new text')
    await user.upload(upload, new File(['keep'], 'next.txt'))
    await act(async () => {
      finish()
      await result
    })
    expect(field).toHaveValue('new text')
    expect(screen.getByText('next.txt')).toBeVisible()
  }
)
