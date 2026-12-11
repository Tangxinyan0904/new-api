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
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import { StudioRouteCompatibilityError } from '../api'
import { downloadStudioImage } from '../image-file'
import { ImageResults } from '../image-results'

vi.mock('../image-file', () => ({
  downloadStudioImage: vi.fn(),
  readStudioImageBlob: vi.fn(),
}))

afterEach(() => vi.unstubAllGlobals())

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

it('offers a manual switch only for a pre-submit route error', async () => {
  const onUseCurrentSite = vi.fn()
  const user = userEvent.setup()
  const { rerender } = render(
    <ImageResults
      pending={false}
      error={new StudioRouteCompatibilityError('Update the destination node.')}
      onUseCurrentSite={onUseCurrentSite}
    />
  )
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Update the destination node.'
  )
  expect(onUseCurrentSite).not.toHaveBeenCalled()
  await user.click(
    screen.getByRole('button', { name: 'Switch to current site' })
  )
  expect(onUseCurrentSite).toHaveBeenCalledTimes(1)
  rerender(
    <ImageResults
      pending={false}
      error={new Error('Delivery status unknown')}
      onUseCurrentSite={onUseCurrentSite}
    />
  )
  expect(screen.queryByRole('button')).toBeNull()
  expect(screen.getByRole('alert')).toHaveTextContent('Delivery status unknown')
})

it('downloads a saved original and deletes only the confirmed image', async () => {
  const user = userEvent.setup()
  const blob = new Blob(['png'], { type: 'image/png' })
  vi.stubGlobal(
    'URL',
    Object.assign(class extends URL {}, {
      createObjectURL: vi.fn(() => 'blob:preview'),
      revokeObjectURL: vi.fn(),
    })
  )
  const onRemove = vi.fn().mockResolvedValue(undefined)
  const history = [
    { id: 'a', userID: 1, blob, createdAt: 2 },
    { id: 'b', userID: 1, blob, createdAt: 1 },
  ]
  render(
    <ImageResults
      pending={false}
      error={null}
      history={history}
      images={[{ id: 'a', src: 'https://outside.test/a', extension: '' }]}
      onRemove={onRemove}
    />
  )
  const thumbnails = within(
    screen.getByRole('group', { name: 'Recent images' })
  ).getAllByRole('button')
  expect(thumbnails).toHaveLength(2)
  await user.click(thumbnails[1])
  await user.click(screen.getByRole('button', { name: 'Download' }))
  expect(downloadStudioImage).toHaveBeenCalledWith(blob, 'b')
  await user.click(screen.getByRole('button', { name: 'Delete' }))
  expect(onRemove).not.toHaveBeenCalled()
  await user.click(
    within(screen.getByRole('alertdialog')).getByRole('button', {
      name: 'Delete',
    })
  )
  await waitFor(() => expect(onRemove).toHaveBeenCalledWith('b'))
})
