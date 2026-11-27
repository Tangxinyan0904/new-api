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
import { isAxiosError } from 'axios'

import { api } from '@/lib/api'
import { requireServerSuccess } from '@/lib/server-error-message'

export const drawCounts = [1, 10, 20] as const
export type DrawCount = (typeof drawCounts)[number]
export type WheelPrize = { amount_usd: number; weight: number }
export type WheelDraw = {
  id: number
  request_id: string
  count: number
  rewards: number[]
  total_usd: number
  created_at: number
}
export type WheelState = {
  enabled: boolean
  spins: number
  progress_usd: number
  threshold_usd: number
  prizes: WheelPrize[]
  history: WheelDraw[]
}
export type DrawRequest = { count: DrawCount; request_id: string }

export async function getWheel(signal?: AbortSignal): Promise<WheelState> {
  const response = await api.get<{ success: boolean; data: WheelState }>(
    '/api/user/wheel',
    { signal, disableDuplicate: true }
  )
  return requireServerSuccess(response.data).data
}

export async function drawWheel(request: DrawRequest): Promise<WheelDraw> {
  const response = await api.post<{ success: boolean; data: WheelDraw }>(
    '/api/user/wheel/draw',
    request
  )
  return requireServerSuccess(response.data).data
}

// A business rejection is conclusive. A lost response might follow a commit;
// preserve the same request ID until its outcome can be retrieved.
export function isDrawRejected(error: unknown) {
  let body: unknown
  if (isAxiosError(error)) {
    if (!error.response || error.response.status >= 500) return false
    body = error.response.data
  } else if (error instanceof Error) {
    body = error.cause
  }
  return (
    typeof body === 'object' &&
    body != null &&
    'success' in body &&
    body.success === false &&
    'message_key' in body
  )
}

export function readPendingDraw(key: string): DrawRequest | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? 'null')
    if (
      drawCounts.includes(value?.count) &&
      typeof value?.request_id === 'string' &&
      /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value.request_id)
    ) {
      return value
    }
  } catch {
    // A blocked or malformed storage entry doesn't prevent a draw.
  }
  return null
}

export function storePendingDraw(key: string, request: DrawRequest | null) {
  try {
    if (request) sessionStorage.setItem(key, JSON.stringify(request))
    else sessionStorage.removeItem(key)
  } catch {
    // The page still retains the pending ID in memory.
  }
}
