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
import { api } from '@/lib/api'
import { requireServerSuccess } from '@/lib/server-error-message'

import type { SystemTask } from '../types'

export type ReviewCleanupTask = SystemTask<
  { through: number },
  { progress: number; processed: number; total: number },
  { deleted_count: number }
>

export interface ReviewStorage {
  records: number
  stored_bytes: number
  saved_bytes?: number
  task?: ReviewCleanupTask
}

export async function getReviewStorage({ signal }: { signal: AbortSignal }) {
  const { data } = await api.get<Response<ReviewStorage>>(
    '/api/content-review/storage',
    { signal, skipBusinessError: true }
  )
  return requireServerSuccess(data).data
}

export async function clearReviewStorage() {
  const { data } = await api.post<Response<ReviewCleanupTask>>(
    '/api/content-review/storage/clear',
    { confirmed: true },
    { skipBusinessError: true }
  )
  return requireServerSuccess(data).data
}

export interface ReviewSettings {
  enabled: boolean
  scope: 'all' | 'user'
  model_scope: 'all' | 'selected'
  selected_models: string[]
  user_id: number
  retention_days: number
  ai_enabled: boolean
  base_url: string
  model: string
  instructions: string
  has_api_key: boolean
  storage_unavailable?: boolean
}

type Credentials = {
  api_key: string
  clear_key: boolean
}

type Response<T> = { success: boolean; data: T }

export async function getReviewSettings() {
  const { data } = await api.get<Response<ReviewSettings>>(
    '/api/content-review/settings'
  )
  return requireServerSuccess(data).data
}

export async function updateReviewSettings(
  values: Omit<ReviewSettings, 'has_api_key' | 'storage_unavailable'> &
    Credentials
) {
  const { data } = await api.put<Response<ReviewSettings>>(
    '/api/content-review/settings',
    values,
    { skipBusinessError: true }
  )
  return requireServerSuccess(data).data
}

export async function getReviewModels(
  input: Credentials & { base_url: string }
) {
  const { data } = await api.post<Response<string[]>>(
    '/api/content-review/models',
    input,
    { skipBusinessError: true, timeout: 20000 }
  )
  return requireServerSuccess(data).data
}
