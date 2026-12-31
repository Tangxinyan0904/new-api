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

import type { ScheduledActivity } from './schedule'

export type ActivityName = 'wheel' | 'cashback' | 'invite'
export type CashbackConfig = ScheduledActivity & {
  rate_percent: number
  daily_cap_quota: number
}
export interface ActivityCenter {
  now: number
  notices?: Partial<Record<ActivityName | 'invite_slogan', string>>
  rewards?: ActivityCredit
  wheel: ScheduledActivity & { threshold_usd: number }
  cashback: CashbackConfig
  invite: ScheduledActivity & {
    rate_percent: number
    invitee_cap_quota: number
    period: number
  }
}

export interface WeeklyReport {
  start_time: number
  end_time: number
  calls: number
  tokens: number
  model: string
  group: string
  ratio: number | null
  official_ratio: number | null
  savings_percent: number | null
}

export interface ActivityCredit {
  wheel_quota: number
  cashback_quota: number
  pending_quota: number
  revision: number
}
export type ReviewStatus = 'pending' | 'approved' | 'returned' | 'voided'
export interface ActivityReward {
  id: number
  user_id: number
  username?: string
  display_name?: string
  kind: 'wheel' | 'cashback' | 'transfer'
  source_id: number
  wheel_quota: number
  cashback_quota: number
  status: ReviewStatus | 'earned'
  created_at: number
  reviewed_at?: number
  reviewed_by?: number
  reason?: string
}
type RewardResult<T> = { success: boolean; data: T }

export async function requestActivityTransfer(revision: number) {
  const { data } = await api.post<RewardResult<ActivityReward>>(
    '/api/user/activity-rewards/transfer',
    { revision },
    { singleUseAuthorization: true }
  )
  return requireServerSuccess(data).data
}

export async function listActivityRewards(
  review: boolean,
  page: number,
  pageSize: number,
  status: string,
  signal: AbortSignal
) {
  const path = review ? 'requests' : 'history'
  const { data } = await api.get<
    RewardResult<{ items: ActivityReward[]; total: number }>
  >(`/api/user/activity-rewards/${path}`, {
    params: {
      p: page,
      page_size: pageSize,
      status: review && status ? status : undefined,
    },
    signal,
    disableDuplicate: true,
  })
  return requireServerSuccess(data).data
}

export async function reviewActivityTransfer(
  id: number,
  action: 'approve' | 'reject',
  voidCredit: boolean,
  reason: string
) {
  const { data } = await api.post<RewardResult<ActivityReward>>(
    `/api/user/activity-rewards/requests/${id}/${action}`,
    action === 'reject'
      ? { void: voidCredit, reason: reason.trim() }
      : undefined,
    { singleUseAuthorization: true }
  )
  return requireServerSuccess(data).data
}

export interface CashbackDay {
  day_start: number
  usage_quota: number
  rate_basis_points: number
  daily_cap_quota: number
  claimed_at: number
  reward_quota: number
}
export interface CashbackState {
  today_start: number
  history: CashbackDay[]
  config: CashbackConfig
}

export async function getActivityCenter(signal: AbortSignal) {
  const { data } = await api.get<{ success: boolean; data: ActivityCenter }>(
    '/api/user/activities',
    { signal, disableDuplicate: true }
  )
  return requireServerSuccess(data).data
}

export async function getWeeklyReport(signal: AbortSignal) {
  const { data } = await api.get<{ success: boolean; data: WeeklyReport }>(
    '/api/user/affiliate/weekly',
    { signal, disableDuplicate: true, skipErrorHandler: true }
  )
  return requireServerSuccess(data).data
}

export async function getCashback(signal: AbortSignal) {
  const { data } = await api.get<{ success: boolean; data: CashbackState }>(
    '/api/user/cashback',
    { signal, disableDuplicate: true }
  )
  return requireServerSuccess(data).data
}

export async function claimCashback(dayStart: number) {
  const { data } = await api.post<{ success: boolean; data: CashbackDay }>(
    '/api/user/cashback/claim',
    { day_start: dayStart }
  )
  return requireServerSuccess(data).data
}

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
