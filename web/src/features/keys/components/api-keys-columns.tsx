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
import { useQuery } from '@tanstack/react-query'
import type { ColumnDef } from '@tanstack/react-table'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { StatusBadge } from '@/components/status-badge'
import { Checkbox } from '@/components/ui/checkbox'
import { useThemeCustomization } from '@/context/theme-customization-provider'
import { toIntlLocale } from '@/i18n/languages'
import { getUserGroups } from '@/lib/api'
import { getCurrencyDisplay } from '@/lib/currency'
import { formatQuota } from '@/lib/format'
import { requireServerSuccess } from '@/lib/server-error-message'
import { useSystemConfigStore } from '@/stores/system-config-store'

import { getApiKeyActivity } from '../api'
import { API_KEY_ACTIVITY_REFRESH_MS, API_KEY_STATUSES } from '../constants'
import type { ApiKey, ApiKeyActivity } from '../types'
import type { ApiKeyGroupOption } from './api-key-group-combobox'
import { ApiKeyQuotaCell } from './api-key-quota-cell'
import {
  ApiKeyActivityCell,
  ApiKeyTimestampCell,
} from './api-key-timestamp-cell'
import {
  ApiKeyCell,
  ApiKeyConcurrencyCell,
  EditableApiKeyGroupCell,
  IpRestrictionsCell,
  ModelLimitsCell,
} from './api-keys-cells'
import { DataTableRowActions } from './data-table-row-actions'

type GroupOptionsData = {
  options: ApiKeyGroupOption[]
}

const EMPTY_GROUP_OPTIONS_DATA: GroupOptionsData = {
  options: [],
}

function useGroupOptions(): GroupOptionsData {
  const { data } = useQuery({
    queryKey: ['user-groups'],
    queryFn: async () => requireServerSuccess(await getUserGroups()),
    staleTime: 0,
    select: (res) => {
      if (!res.success || !res.data) return EMPTY_GROUP_OPTIONS_DATA
      const options: ApiKeyGroupOption[] = []
      for (const [group, info] of Object.entries(res.data)) {
        options.push({
          value: group,
          label: group,
          desc: info.desc || group,
          ratio: info.ratio,
          originalRatio: info.original_ratio,
          recommended: info.recommended,
        })
      }
      return { options }
    },
  })

  return data ?? EMPTY_GROUP_OPTIONS_DATA
}

/** Activity per key id; undefined until the first response arrives. */
function useApiKeyActivity(): Map<number, ApiKeyActivity> | undefined {
  const { data } = useQuery({
    queryKey: ['api-key-activity'],
    queryFn: async () => requireServerSuccess(await getApiKeyActivity()),
    refetchInterval: API_KEY_ACTIVITY_REFRESH_MS,
    meta: { errorToast: false },
    select: (res) =>
      new Map((res.data ?? []).map((stat) => [stat.token_id, stat])),
  })
  return data
}

export function useApiKeysColumns(now: number): ColumnDef<ApiKey>[] {
  const { t, i18n } = useTranslation()
  const anime = useThemeCustomization().customization.style === 'anime'
  useSystemConfigStore((state) => state.config.currency)
  const { meta: currency } = getCurrencyDisplay()
  const quotaUnit = currency.kind === 'tokens' ? t('Tokens') : currency.symbol
  const { options: groupOptions } = useGroupOptions()
  // TanStack renders the cell function as a React component. Keep its
  // identity stable while the clock and activity counters refresh.
  const groupColumn = useMemo<ColumnDef<ApiKey>>(
    () => ({
      accessorKey: 'group',
      header: t('Group'),
      cell: ({ row }) => (
        <EditableApiKeyGroupCell
          apiKey={row.original}
          groupOptions={groupOptions}
        />
      ),
      enableSorting: false,
      size: anime ? 205 : 400,
      meta: { mobileHidden: true },
    }),
    [anime, groupOptions, t]
  )
  const activity = useApiKeyActivity()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const justNowLabel = t('Just now')
  return useMemo<ColumnDef<ApiKey>[]>(
    () => [
      {
        id: 'select',
        header: ({ table }) => (
          <Checkbox
            checked={table.getIsAllPageRowsSelected()}
            indeterminate={table.getIsSomePageRowsSelected()}
            onCheckedChange={(value) =>
              table.toggleAllPageRowsSelected(!!value)
            }
            aria-label={t('Select all')}
            className='translate-y-[2px]'
          />
        ),
        cell: ({ row }) => (
          <Checkbox
            checked={row.getIsSelected()}
            onCheckedChange={(value) => row.toggleSelected(!!value)}
            aria-label={t('Select row')}
            className='translate-y-[2px]'
          />
        ),
        enableSorting: false,
        enableHiding: false,
        size: 40,
      },
      {
        accessorKey: 'name',
        header: t('Name'),
        cell: ({ row }) => (
          <span className='font-medium'>{row.getValue('name')}</span>
        ),
        size: anime ? 124 : 180,
        meta: { mobileTitle: true },
      },
      {
        accessorKey: 'status',
        header: t('Status'),
        cell: ({ row }) => {
          const statusConfig =
            API_KEY_STATUSES[row.getValue('status') as number]
          if (!statusConfig) return null
          return (
            <StatusBadge
              label={t(statusConfig.label)}
              variant={statusConfig.variant}
              copyable={false}
              className='-ml-1.5'
            />
          )
        },
        filterFn: (row, id, value) => value.includes(String(row.getValue(id))),
        size: anime ? 90 : 120,
        meta: { mobileBadge: true },
      },
      {
        id: 'key',
        accessorKey: 'key',
        header: t('API Key'),
        cell: ({ row }) => <ApiKeyCell apiKey={row.original} />,
        enableSorting: false,
        size: anime ? 226 : 260,
      },
      {
        id: 'quota',
        accessorKey: 'remain_quota',
        header: `${t('Quota')} (${quotaUnit})`,
        cell: ({ row }) => <ApiKeyQuotaCell apiKey={row.original} now={now} />,
        size: anime ? 156 : 260,
        minSize: anime ? 156 : 260,
      },
      {
        id: 'today_quota',
        accessorKey: 'today_quota',
        header: t('Today Usage'),
        cell: ({ row }) => (
          <span className='font-medium tabular-nums'>
            {formatQuota(row.original.today_quota ?? 0)}
          </span>
        ),
        size: anime ? 105 : 150,
      },
      groupColumn,
      {
        id: 'model_limits',
        accessorKey: 'model_limits',
        header: t('Models'),
        cell: ({ row }) => <ModelLimitsCell apiKey={row.original} />,
        enableSorting: false,
        size: 160,
        meta: { mobileHidden: true },
      },
      {
        id: 'allow_ips',
        accessorKey: 'allow_ips',
        header: t('IP Restriction'),
        cell: ({ row }) => <IpRestrictionsCell apiKey={row.original} />,
        enableSorting: false,
        size: 160,
        meta: { mobileHidden: true },
      },
      {
        id: 'concurrency_rpm',
        header: t('Concurrency / RPM'),
        cell: ({ row }) => (
          <ApiKeyConcurrencyCell
            stat={activity?.get(row.original.id)}
            loaded={activity !== undefined}
          />
        ),
        enableSorting: false,
        size: anime ? 108 : 130,
      },
      {
        id: 'activity_time',
        accessorKey: 'created_time',
        header: t('Time'),
        cell: ({ row }) => (
          <ApiKeyActivityCell apiKey={row.original} now={now} />
        ),
        size: 220,
        meta: { mobileHidden: true },
      },
      {
        accessorKey: 'expired_time',
        header: t('Expires'),
        cell: ({ row }) => {
          const expiredTime = row.getValue('expired_time') as number
          if (expiredTime === -1) {
            return (
              <StatusBadge
                label={t('Never')}
                variant='neutral'
                copyable={false}
                className='-ml-1.5'
              />
            )
          }
          return (
            <ApiKeyTimestampCell
              timestamp={expiredTime}
              now={now}
              locale={locale}
              justNowLabel={justNowLabel}
              className={
                expiredTime * 1000 <= now
                  ? 'text-destructive'
                  : 'text-muted-foreground'
              }
            />
          )
        },
        size: anime ? 74 : 180,
        meta: { mobileHidden: true },
      },
      {
        id: 'actions',
        header: () => t('Actions'),
        cell: ({ row }) => <DataTableRowActions row={row} />,
        meta: { pinned: 'right' as const },
      },
    ],
    [t, quotaUnit, now, groupColumn, activity, locale, justNowLabel, anime]
  )
}
