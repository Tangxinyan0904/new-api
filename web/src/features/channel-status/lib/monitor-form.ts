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
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { z } from 'zod'

import { handleServerError } from '@/lib/handle-server-error'

import { channelStatusQueryKeys, saveChannelStatusMonitor } from '../api'
import type { ChannelStatusItem, ChannelStatusMonitorInput } from '../types'

export const NAME_COLOR_PATTERN = /^#[0-9A-Fa-f]{6}$/

const displayPercentage = z
  .string()
  .trim()
  .refine(
    (value) => /^\d+(\.\d{1,2})?$/.test(value) && Number(value) <= 100,
    'Enter a value from 0 to 100 with up to two decimal places.'
  )

function isCacheThreshold(value: string) {
  return /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 100
}

export const cacheFormSchema = z.object({
  cache_hit_threshold: z
    .string()
    .trim()
    .refine(isCacheThreshold, 'Enter an integer from 1 to 100.'),
  cache_compensation: displayPercentage,
  cache_display_cap: displayPercentage,
})

export const monitorFormSchema = cacheFormSchema.extend({
  group: z.string().trim().min(1, 'Choose a group'),
  public_name: z
    .string()
    .trim()
    .min(1, 'Display name is required')
    .max(128, 'Display name is too long'),
  name_color: z
    .string()
    .trim()
    .refine(
      (value) => value === '' || NAME_COLOR_PATTERN.test(value),
      'Name color must use #RRGGBB format'
    )
    .transform((value) => value.toUpperCase()),
  public_enabled: z.boolean(),
  // In the main editor, an empty threshold still turns the cache figures off.
  cache_hit_threshold: z
    .string()
    .trim()
    .refine(
      (value) => value === '' || isCacheThreshold(value),
      'Cache hit threshold must be from 1 to 100, or empty'
    ),
})

export type MonitorFormInput = z.input<typeof monitorFormSchema>
export type MonitorFormValues = z.output<typeof monitorFormSchema>
export type CacheFormValues = z.infer<typeof cacheFormSchema>

export function cacheFormValues(
  monitor: ChannelStatusItem | null
): CacheFormValues {
  return {
    cache_hit_threshold: monitor?.cache_hit_threshold
      ? String(monitor.cache_hit_threshold)
      : '',
    cache_compensation: String(monitor?.cache_compensation ?? 0),
    cache_display_cap: String(monitor?.cache_display_cap ?? 100),
  }
}

export function useSaveMonitor(
  id: number | undefined,
  onOpenChange: (open: boolean) => void
) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (values: MonitorFormValues) => {
      const input: ChannelStatusMonitorInput = {
        ...values,
        cache_hit_threshold: Number(values.cache_hit_threshold),
        cache_compensation: Number(values.cache_compensation),
        cache_display_cap: Number(values.cache_display_cap),
      }
      return saveChannelStatusMonitor(input, id)
    },
    onSuccess: async (result) => {
      if (!result.success) {
        handleServerError(result)
        return
      }
      toast.success(id ? t('Monitor updated') : t('Monitor added'))
      onOpenChange(false)
      await queryClient.invalidateQueries({
        queryKey: channelStatusQueryKeys.all,
      })
    },
  })
}

/** A histogram bin is the count of requests with this whole-percent hit rate. */
export function cachePassSample(monitor: ChannelStatusItem, threshold: number) {
  if (threshold === monitor.cache_hit_threshold) {
    return {
      raw: monitor.cache_request_count > 0 ? monitor.cache_hit_share : null,
      total: monitor.cache_request_count,
      hits: monitor.cache_hit_count,
    }
  }
  const bins = monitor.cache_hit_histogram
  if (bins?.length !== 101) return null
  let total = 0
  let hits = 0
  for (const [rate, count] of bins.entries()) {
    total += count
    if (rate >= threshold) hits += count
  }
  return { raw: total > 0 ? (hits * 100) / total : null, total, hits }
}
