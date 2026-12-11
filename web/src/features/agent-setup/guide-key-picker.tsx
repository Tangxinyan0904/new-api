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
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { fetchTokenKey, getApiKey, getApiKeys } from '@/features/keys/api'
import { API_KEY_STATUS } from '@/features/keys/constants'
import type { ApiKey } from '@/features/keys/types'
import { useAuthStore } from '@/stores/auth-store'

import type { AgentGuideKeyScope } from './guide-context'

type KeySelection = {
  onChange: (key: string, scope?: AgentGuideKeyScope) => void
}
type KeyChoice = Pick<ApiKey, 'id' | 'name' | 'group' | 'expired_time'>
const PAGE_SIZE = 10

function isEligible(key: ApiKey) {
  return (
    key.status === API_KEY_STATUS.ENABLED &&
    (key.expired_time === -1 || key.expired_time > Date.now() / 1000) &&
    (key.unlimited_quota || key.remain_quota > 0)
  )
}

export function GuideKeyPicker(props: KeySelection) {
  const userId = useAuthStore((s) => s.auth.user?.id)
  const sid = useAuthStore((s) => s.auth.session?.sid)
  if (!userId) return null
  return (
    <SessionKeyPicker
      key={JSON.stringify([userId, sid])}
      userId={userId}
      sid={sid}
      onChange={props.onChange}
    />
  )
}

function SessionKeyPicker(
  props: KeySelection & { userId: number; sid?: string }
) {
  const { t } = useTranslation()
  const control = useId()
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [choices, setChoices] = useState<KeyChoice[]>([])
  const [selectedId, setSelectedId] = useState('')
  const [applied, setApplied] = useState<KeyChoice | null>(null)
  const [busy, setBusy] = useState<'list' | 'key' | null>(null)
  const [problem, setProblem] = useState<'list' | 'key' | null>(null)
  const revision = useRef(0)
  const mounted = useRef(false)
  const onChange = useRef(props.onChange)

  useLayoutEffect(() => {
    onChange.current = props.onChange
  }, [props.onChange])
  useLayoutEffect(() => {
    revision.current++
    mounted.current = true
    return () => {
      mounted.current = false
      onChange.current('')
    }
  }, [])
  useEffect(() => {
    if (!applied || applied.expired_time === -1) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const expire = () => {
      const remaining = applied.expired_time * 1000 - Date.now()
      if (remaining > 0) {
        timer = setTimeout(expire, Math.min(remaining, 2_147_483_647))
        return
      }
      onChange.current('')
      setApplied(null)
    }
    expire()
    return () => clearTimeout(timer)
  }, [applied])

  function current(id: number) {
    const auth = useAuthStore.getState().auth
    return (
      mounted.current &&
      revision.current === id &&
      auth.user?.id === props.userId &&
      auth.session?.sid === props.sid
    )
  }

  function clear() {
    revision.current++
    onChange.current('')
    setApplied(null)
    setSelectedId('')
    setChoices([])
    setOpen(false)
    setBusy(null)
    setProblem(null)
  }

  async function list(nextPage: number) {
    const id = ++revision.current
    setOpen(true)
    setBusy('list')
    setChoices([])
    setSelectedId('')
    setPage(nextPage)
    setProblem(null)
    try {
      const response = await getApiKeys({ p: nextPage, size: PAGE_SIZE })
      if (!current(id)) return
      if (!response.success || !response.data) {
        setProblem('list')
        return
      }
      setTotal(response.data.total)
      setChoices(
        response.data.items.filter(isEligible).map((k) => ({
          id: k.id,
          name: k.name,
          group: k.group,
          expired_time: k.expired_time,
        }))
      )
    } catch {
      if (current(id)) setProblem('list')
    } finally {
      if (current(id)) setBusy(null)
    }
  }

  async function applyKey() {
    const candidate = choices.find((key) => String(key.id) === selectedId)
    if (!candidate) return
    const id = ++revision.current
    setBusy('key')
    setProblem(null)
    try {
      const details = await getApiKey(candidate.id)
      if (!current(id)) return
      const key = details.data
      if (
        !details.success ||
        !key ||
        key.id !== candidate.id ||
        !isEligible(key)
      ) {
        setProblem('key')
        return
      }
      const secret = await fetchTokenKey(candidate.id)
      if (!current(id)) return
      const raw = secret.data?.key
      if (
        !secret.success ||
        !raw ||
        !/^[A-Za-z0-9_-]+$/.test(raw) ||
        !isEligible(key)
      ) {
        setProblem('key')
        return
      }
      onChange.current(raw.startsWith('sk-') ? raw : `sk-${raw}`, {
        group: key.group || '',
        auto_groups: key.auto_groups || [],
        model_limits_enabled: key.model_limits_enabled,
        model_limits: key.model_limits || '',
      })
      setApplied({
        id: key.id,
        name: key.name,
        group: key.group,
        expired_time: key.expired_time,
      })
      setChoices([])
      setOpen(false)
    } catch {
      if (current(id)) setProblem('key')
    } finally {
      if (current(id)) setBusy(null)
    }
  }

  if (applied) {
    return (
      <div className='flex flex-wrap items-center gap-2'>
        <span role='status' className='text-muted-foreground text-sm'>
          {t('Using {{name}} for copying', {
            name: applied.name || `#${applied.id}`,
          })}
        </span>
        <Button type='button' size='sm' variant='outline' onClick={clear}>
          {t('Use a placeholder')}
        </Button>
      </div>
    )
  }
  if (!open) {
    return (
      <Button
        type='button'
        size='sm'
        variant='outline'
        onClick={() => void list(1)}
      >
        {t('Choose an API key')}
      </Button>
    )
  }

  return (
    <div className='grid min-w-0 gap-2 rounded-lg border p-3'>
      <p className='text-muted-foreground text-xs'>
        {t(
          'Examples stay masked. Copied settings will include the selected key.'
        )}
      </p>
      {busy === 'list' && (
        <p role='status' className='text-sm'>
          {t('Loading...')}
        </p>
      )}
      {problem && (
        <p role='alert' className='text-destructive text-sm'>
          {problem === 'list'
            ? t('Your API keys could not be loaded.')
            : t('Key unavailable. Choose another key or try again.')}
        </p>
      )}
      {busy !== 'list' && !choices.length && !problem && (
        <p className='text-muted-foreground text-sm'>
          {t('No eligible keys on this page.')}
        </p>
      )}
      {!!choices.length && (
        <>
          <Label htmlFor={control}>{t('API key')}</Label>
          <NativeSelect
            id={control}
            value={selectedId}
            onChange={(e) => {
              revision.current++
              setBusy(null)
              setProblem(null)
              setSelectedId(e.target.value)
            }}
            className='w-full'
          >
            <NativeSelectOption value=''>
              {t('Choose an API key')}
            </NativeSelectOption>
            {choices.map((key) => (
              <NativeSelectOption value={String(key.id)} key={key.id}>
                {key.name || `#${key.id}`}
                {key.group ? ` · ${key.group}` : ''} (#{key.id})
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </>
      )}
      <div className='flex flex-wrap items-center gap-2'>
        {problem === 'list' && (
          <Button
            type='button'
            variant='outline'
            size='sm'
            onClick={() => void list(page)}
          >
            {t('Retry')}
          </Button>
        )}
        {page > 1 && (
          <Button
            type='button'
            variant='outline'
            size='sm'
            disabled={!!busy}
            onClick={() => void list(page - 1)}
          >
            {t('Previous')}
          </Button>
        )}
        {page * PAGE_SIZE < total && (
          <Button
            type='button'
            variant='outline'
            size='sm'
            disabled={!!busy}
            onClick={() => void list(page + 1)}
          >
            {t('Next')}
          </Button>
        )}
        {!!choices.length && (
          <Button
            type='button'
            size='sm'
            disabled={!selectedId || !!busy}
            onClick={() => void applyKey()}
          >
            {t('Use this key when copying')}
          </Button>
        )}
        <Button type='button' variant='ghost' size='sm' onClick={clear}>
          {t('Cancel')}
        </Button>
      </div>
    </div>
  )
}
