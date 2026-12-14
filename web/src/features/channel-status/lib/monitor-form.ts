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

const seconds = z
  .string()
  .trim()
  .refine(
    (value) =>
      /^\d+(\.\d{1,3})?$/.test(value) &&
      Number.isSafeInteger(Math.round(Number(value) * 1000)),
    'Enter a non-negative time in seconds with up to three decimal places.'
  )
export const firstTokenFormSchema = z.object({
  first_token_compensation: seconds,
  first_token_floor: seconds,
})

export const metricFormSchema = firstTokenFormSchema.extend({
  cache_enabled: z.boolean(),
  cache_compensation: displayPercentage,
  cache_display_cap: displayPercentage,
})

export const monitorFormSchema = metricFormSchema.extend({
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
})

export type MonitorFormInput = z.input<typeof monitorFormSchema>
export type MonitorFormValues = z.output<typeof monitorFormSchema>
export type MetricFormValues = z.infer<typeof metricFormSchema>

export function metricFormValues(
  monitor: ChannelStatusItem | null
): MetricFormValues {
  return {
    cache_enabled: monitor?.cache_enabled ?? false,
    first_token_compensation: String(
      (monitor?.first_token_compensation_ms ?? 0) / 1000
    ),
    first_token_floor: String((monitor?.first_token_floor_ms ?? 0) / 1000),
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
        group: values.group,
        public_name: values.public_name,
        name_color: values.name_color,
        public_enabled: values.public_enabled,
        cache_enabled: values.cache_enabled,
        first_token_compensation_ms: Math.round(
          Number(values.first_token_compensation) * 1000
        ),
        first_token_floor_ms: Math.round(
          Number(values.first_token_floor) * 1000
        ),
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
