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
import { z } from 'zod'
import { createStore } from 'zustand'

import {
  imageParameters,
  openDesignFamily,
  validSeed,
  supportsCompression,
} from '@/features/image-studio/parameters'

const draftSchema = z.object({
  group: z.string().catch(''),
  model: z.string().catch(''),
  selectedURL: z.string().catch(''),
  authMode: z.enum(['account', 'api-key']).catch('account'),
  prompt: z.string().catch(''),
  values: z.record(z.string(), z.string()).catch({}),
})

type ImageStudioDraft = z.infer<typeof draftSchema>
type ImageStudioDraftState = {
  draft: ImageStudioDraft
  update: (patch: Partial<ImageStudioDraft>) => void
}

function readDraft(key: string): ImageStudioDraft {
  try {
    const stored = window.localStorage.getItem(key)
    if (stored) {
      const draft = draftSchema.parse(JSON.parse(stored))
      const values: Record<string, string> = {}
      for (const field of imageParameters(draft.model, draft.values)) {
        const value = draft.values[field.key]
        if (field.choices.includes(value)) values[field.key] = value
      }
      if (values.size === 'custom' && draft.values.customSize !== undefined) {
        values.customSize = draft.values.customSize
      }
      const family = openDesignFamily(draft.model)
      if (
        family === 'seedream55' &&
        draft.values.seed &&
        validSeed(draft.values.seed)
      ) {
        values.seed = draft.values.seed
      }
      if (
        !family &&
        supportsCompression(values.output_format) &&
        draft.values.compression !== undefined
      ) {
        values.compression = draft.values.compression
      }
      return { ...draft, values }
    }
  } catch {
    // Browsers may deny storage, and a previous draft may be malformed.
  }
  return {
    group: '',
    model: '',
    selectedURL: '',
    authMode: 'account',
    prompt: '',
    values: {},
  }
}

export function createImageStudioDraftStore(userID: number) {
  const key = `image-studio-draft:v1:${userID}`
  return createStore<ImageStudioDraftState>()((set, get) => ({
    draft: readDraft(key),
    update(patch) {
      const draft = { ...get().draft, ...patch }
      set({ draft })
      try {
        window.localStorage.setItem(key, JSON.stringify(draft))
      } catch {
        // The current form remains usable when storage is full or unavailable.
      }
    },
  }))
}
