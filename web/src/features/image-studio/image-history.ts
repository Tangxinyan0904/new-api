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
export const STUDIO_IMAGE_HISTORY_LIMIT = 12

export interface StoredStudioImage {
  userID: number
  id: string
  createdAt: number
  blob: Blob
}

// IndexedDB serializes read-write transactions on this store across tabs.
// Adding a batch and evicting old entries in one transaction also means a
// failed write (e.g. a full disk) leaves the previous history intact.
function withImageStore(
  mode: 'readonly' | 'readwrite',
  action: (store: IDBObjectStore) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('newapi-image-studio-history', 1)
    open.addEventListener('upgradeneeded', () => {
      const store = open.result.createObjectStore('images', {
        keyPath: ['userID', 'id'],
      })
      store.createIndex('byUserAndDate', ['userID', 'createdAt'])
    })
    open.addEventListener('error', () => reject(open.error))
    open.addEventListener('success', () => {
      const db = open.result
      let transaction: IDBTransaction | undefined
      try {
        transaction = db.transaction('images', mode)
        transaction.addEventListener('complete', () => resolve())
        transaction.addEventListener('abort', () =>
          reject(
            transaction?.error ??
              new DOMException(
                'Image history transaction aborted',
                'AbortError'
              )
          )
        )
        action(transaction.objectStore('images'))
      } catch (error) {
        transaction?.abort()
        reject(error)
      } finally {
        // Close once the active transaction completes; the next tab can upgrade.
        db.close()
      }
    })
  })
}

function userDateRange(userID: number) {
  return IDBKeyRange.bound([userID, -Infinity], [userID, Infinity])
}

export async function listStudioImages(
  userID: number
): Promise<StoredStudioImage[]> {
  let images: StoredStudioImage[] = []
  await withImageStore('readonly', (store) => {
    const request = store.index('byUserAndDate').getAll(userDateRange(userID))
    request.addEventListener('success', () => {
      images = request.result.reverse()
    })
  })
  return images
}

export async function saveStudioImages(
  userID: number,
  images: ReadonlyArray<Omit<StoredStudioImage, 'userID'>>
): Promise<void> {
  if (images.length === 0) return
  await withImageStore('readwrite', (store) => {
    for (const { id, createdAt, blob } of images) {
      store.put({ userID, id, createdAt, blob })
    }
    const request = store
      .index('byUserAndDate')
      .openKeyCursor(userDateRange(userID), 'prev')
    let skipNewest = true
    request.addEventListener('success', () => {
      const cursor = request.result
      if (!cursor) return
      if (skipNewest) {
        skipNewest = false
        cursor.advance(STUDIO_IMAGE_HISTORY_LIMIT)
        return
      }
      store.delete(cursor.primaryKey)
      cursor.continue()
    })
  })
}

export function deleteStudioImage(userID: number, id: string): Promise<void> {
  return withImageStore('readwrite', (store) => {
    store.delete([userID, id])
  })
}
