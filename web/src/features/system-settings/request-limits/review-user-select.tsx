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
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  Combobox,
  ComboboxCollection,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from '@/components/ui/combobox'
import { useDebounce } from '@/hooks/use-debounce'

import { searchRateLimitUsers } from './api'
import type { RateLimitUserSummary } from './types'

export function ReviewUserSelect(props: {
  value: number
  onChange: (id: number) => void
}) {
  const { t } = useTranslation()
  const [search, setSearch] = useState('')
  const [chosen, setChosen] = useState<RateLimitUserSummary | null>(null)
  const keyword = useDebounce(search.trim(), 300)
  const term = keyword || (props.value ? String(props.value) : '')
  const users = useQuery({
    queryKey: ['rate-limit-user-search', term],
    queryFn: () => searchRateLimitUsers(term),
    enabled: !!term,
  })
  const selected =
    chosen?.id === props.value
      ? chosen
      : users.data?.find((user) => user.id === props.value)
  const label = selected ? `${selected.username} · ID ${selected.id}` : ''
  return (
    <Combobox<RateLimitUserSummary>
      items={users.data ?? []}
      filter={null}
      value={selected ?? null}
      inputValue={
        search ||
        label ||
        (props.value ? t('User #{{id}}', { id: props.value }) : '')
      }
      onInputValueChange={(v, details) => {
        if (
          details.reason === 'input-change' ||
          details.reason === 'input-clear'
        ) {
          setSearch(v)
          if (props.value) props.onChange(0)
        }
      }}
      onValueChange={(user) => {
        setChosen(user)
        setSearch('')
        props.onChange(user?.id ?? 0)
      }}
      itemToStringLabel={(user) => user.username}
      itemToStringValue={(user) => String(user.id)}
      isItemEqualToValue={(a, b) => a.id === b.id}
      autoComplete='none'
    >
      <ComboboxInput
        id='review-account'
        className='w-full'
        aria-label={t('Search users by username or ID')}
        placeholder={t('Search users by username or ID')}
        showClear
      />
      <ComboboxContent>
        <ComboboxList>
          <ComboboxCollection>
            {(user: RateLimitUserSummary) => (
              <ComboboxItem key={user.id} value={user}>
                <span className='truncate'>
                  {user.username} {user.displayName}
                </span>
                <span className='text-muted-foreground ml-auto shrink-0 text-xs'>
                  ID {user.id}
                </span>
              </ComboboxItem>
            )}
          </ComboboxCollection>
        </ComboboxList>
        <ComboboxEmpty>
          {users.isFetching
            ? t('Searching users...')
            : t('No matching users found')}
        </ComboboxEmpty>
      </ComboboxContent>
    </Combobox>
  )
}
