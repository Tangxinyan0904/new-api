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

import type {
  ApiResponse,
  ChannelCostStats,
  BillingAccountInput,
  SharedBillingAccount,
  ChannelUpstreamBillingInput,
} from './types'

const mutationConfig = { skipBusinessError: true, skipErrorHandler: true }

export const channelCostQueryKeys = {
  all: ['channel-costs'] as const,
  accounts: ['channel-costs', 'accounts'] as const,
  stats: (userId?: number) => ['channel-costs', 'stats', userId] as const,
  low: (userId?: number) => ['channel-costs', 'low', userId] as const,
}

export async function getChannelCostStats(): Promise<ChannelCostStats> {
  const res = await api.get<ApiResponse<ChannelCostStats>>(
    '/api/channel-cost/stats'
  )
  return requireServerSuccess(res.data).data as ChannelCostStats
}

export async function getLowUpstreamBalanceCount(): Promise<number> {
  const res = await api.get<ApiResponse<{ low_count: number }>>(
    '/api/channel-cost/upstream',
    {
      params: { summary: true },
    }
  )
  return requireServerSuccess(res.data).data?.low_count ?? 0
}

export async function updateMarginAlert(points: number): Promise<ApiResponse> {
  const res = await api.put(
    '/api/channel-cost/margin-alert',
    { margin_alert_points: points },
    mutationConfig
  )
  return res.data
}

/** A null ratio clears the channel's cost ratio. */
export async function updateChannelCostRatio(
  channelId: number,
  ratio: number | null
): Promise<ApiResponse> {
  const res = await api.put(
    `/api/channel-cost/channels/${channelId}/ratio`,
    { ratio },
    mutationConfig
  )
  return res.data
}

/** The server checks the settings against the upstream before saving. */
export async function updateChannelUpstreamBilling(
  channelId: number,
  input: ChannelUpstreamBillingInput
): Promise<ApiResponse> {
  const res = await api.put(
    `/api/channel-cost/channels/${channelId}/upstream`,
    input,
    mutationConfig
  )
  return res.data
}

const accountsPath = '/api/channel-cost/accounts'

export async function getBillingAccounts(): Promise<SharedBillingAccount[]> {
  const res = await api.get<ApiResponse<SharedBillingAccount[]>>(accountsPath)
  return requireServerSuccess(res.data).data ?? []
}

export async function saveBillingAccount(
  id: string | undefined,
  input: BillingAccountInput
): Promise<ApiResponse> {
  const res = id
    ? await api.put(
        `${accountsPath}/${encodeURIComponent(id)}`,
        input,
        mutationConfig
      )
    : await api.post(accountsPath, input, mutationConfig)
  return res.data
}

export async function deleteBillingAccount(
  account: SharedBillingAccount
): Promise<ApiResponse> {
  const res = await api.delete(
    `${accountsPath}/${encodeURIComponent(account.id)}`,
    { ...mutationConfig, data: { version: account.version } }
  )
  return res.data
}
