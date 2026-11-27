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
import { useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { Dialog } from '@/components/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { handleServerError } from '@/lib/handle-server-error'
import { createWheelRequestId } from '@/lib/wheel-request-id'

import { addUserWheelSpins } from '../api'
import type { User } from '../types'

type SpinGrant = { amount: number; requestId: string }

function loadPendingGrant(key: string): SpinGrant | null {
  try {
    const raw = sessionStorage.getItem(key)
    if (!raw) return null
    const grant = JSON.parse(raw)
    if (
      Number.isInteger(grant?.amount) &&
      grant.amount > 0 &&
      grant.amount <= 1_000_000 &&
      typeof grant.requestId === 'string'
    ) {
      return grant
    }
  } catch {
    // Storage can be unavailable in a private browsing session.
  }
  return null
}

export function UserWheelSpinsControl(props: {
  operatorId: number
  user: Pick<User, 'id' | 'username'>
}) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const storageKey = `wheel-grant:${props.operatorId}:${props.user.id}`
  const [pending, setPending] = useState(() => loadPendingGrant(storageKey))
  const [amount, setAmount] = useState(pending ? String(pending.amount) : '')
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const inFlight = useRef(false)
  const count = Number(amount)
  const valid = /^\d+$/.test(amount) && count >= 1 && count <= 1_000_000

  function remember(grant: SpinGrant | null) {
    setPending(grant)
    try {
      if (grant) sessionStorage.setItem(storageKey, JSON.stringify(grant))
      else sessionStorage.removeItem(storageKey)
    } catch {
      // Keep the ID in component state when storage is unavailable.
    }
  }

  async function submit() {
    if (inFlight.current || !valid) return
    inFlight.current = true
    setSaving(true)
    try {
      const grant =
        pending?.amount === count
          ? pending
          : { amount: count, requestId: createWheelRequestId() }
      remember(grant)
      const result = await addUserWheelSpins(
        props.user.id,
        grant.amount,
        grant.requestId
      )
      if (!result.success) {
        remember(null)
        handleServerError(result)
        return
      }
      remember(null)
      setAmount('')
      setOpen(false)
      toast.success(t('Wheel spins added'))
      void queryClient.invalidateQueries({ queryKey: ['users'] })
      void queryClient.invalidateQueries({ queryKey: ['user', props.user.id] })
      void queryClient.invalidateQueries({ queryKey: ['activity-wheel'] })
    } catch (error) {
      handleServerError(error)
    } finally {
      inFlight.current = false
      setSaving(false)
    }
  }

  return (
    <>
      <Button
        type='button'
        variant='outline'
        className='w-fit'
        onClick={() => setOpen(true)}
      >
        {t('Add wheel spins')}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (inFlight.current) return
          if (!next && !pending) setAmount('')
          setOpen(next)
        }}
        title={t('Add wheel spins')}
        description={t('Add spins to {{username}}', {
          username: props.user.username,
        })}
        contentHeight='auto'
        footer={
          <>
            <Button
              type='button'
              variant='outline'
              disabled={saving}
              onClick={() => {
                setOpen(false)
                if (!pending) setAmount('')
              }}
            >
              {t('Cancel')}
            </Button>
            <Button type='button' disabled={saving || !valid} onClick={submit}>
              {t('Confirm')}
            </Button>
          </>
        }
      >
        <div className='space-y-2'>
          <Label htmlFor='wheel-spins-to-add'>{t('Spins to add')}</Label>
          <Input
            id='wheel-spins-to-add'
            type='number'
            min={1}
            max={1000000}
            step={1}
            value={amount}
            disabled={saving}
            readOnly={pending !== null}
            aria-invalid={amount !== '' && !valid}
            aria-describedby={
              amount !== '' && !valid ? 'wheel-spins-error' : undefined
            }
            onChange={(e) => setAmount(e.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                event.stopPropagation()
                void submit()
              }
            }}
          />
          {amount !== '' && !valid && (
            <p
              id='wheel-spins-error'
              role='alert'
              className='text-destructive text-sm'
            >
              {t('Enter a whole number from 1 to 1,000,000.')}
            </p>
          )}
          {pending && !saving && (
            <p role='status' className='text-muted-foreground text-sm'>
              {t('Delivery is unconfirmed. Retry to check this spin grant.')}
            </p>
          )}
        </div>
      </Dialog>
    </>
  )
}
