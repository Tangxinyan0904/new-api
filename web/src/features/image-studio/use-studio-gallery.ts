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
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'

import type { StudioImage } from './api'
import { readStudioImageBlob } from './image-file'
import {
  deleteStudioImage,
  listStudioImages,
  saveStudioImages,
} from './image-history'

// Share the original bytes between autosave and a download started before it finishes.
const originals = new WeakMap<StudioImage, Promise<Blob>>()

export function getStudioImageOriginal(image: StudioImage): Promise<Blob> {
  const existing = originals.get(image)
  if (existing) return existing
  const read = readStudioImageBlob(image).catch((error: unknown) => {
    originals.delete(image)
    throw error
  })
  originals.set(image, read)
  return read
}

export function useStudioGallery(userID: number) {
  const client = useQueryClient()
  const key = ['image-studio', 'history', userID] as const
  const history = useQuery({
    queryKey: key,
    queryFn: () => listStudioImages(userID),
    refetchOnWindowFocus: 'always',
    retry: false,
    gcTime: 0,
    meta: { errorToast: false },
  })
  const latestBatch = useRef<StudioImage[]>([])
  const [failedIDs, setFailedIDs] = useState<string[]>([])

  async function remember(images: StudioImage[]) {
    latestBatch.current = images
    setFailedIDs([])
    const failures: string[] = []
    const createdAt = Date.now()
    // Save each original as soon as it is ready. One oversized or inaccessible
    // picture must not prevent the other results in the response from being saved.
    for (const [i, image] of images.entries()) {
      try {
        const blob = await getStudioImageOriginal(image)
        await saveStudioImages(userID, [
          { id: image.id, blob, createdAt: createdAt - i },
        ])
      } catch {
        failures.push(image.id)
      }
    }
    if (latestBatch.current === images) setFailedIDs(failures)
    if (images.length) await client.invalidateQueries({ queryKey: key })
  }

  async function remove(id: string) {
    await deleteStudioImage(userID, id)
    await client.invalidateQueries({ queryKey: key })
  }

  return { history, failedIDs, remember, remove }
}
