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
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useReducedMotion } from 'motion/react'
import { useEffect, useMemo, useRef, useState } from 'react'

import { getSelf } from '@/lib/api'
import { createWheelRequestId } from '@/lib/wheel-request-id'
import { useAuthStore } from '@/stores/auth-store'

import {
  drawWheel,
  getWheel,
  isDrawRejected,
  readPendingDraw,
  storePendingDraw,
  type DrawRequest,
  type WheelDraw,
  type WheelState,
} from './api'
import { wheelSectors } from './wheel-sectors'

export function useWheelActivity(userId: number) {
  const reduceMotion = Boolean(useReducedMotion())
  const client = useQueryClient()
  const queryKey = ['activity-wheel', userId] as const
  const storageKey = `wheel-draw:${userId}`
  const [pending, setPending] = useState<DrawRequest | null>(() =>
    readPendingDraw(storageKey)
  )
  const [lastDraw, setLastDraw] = useState<WheelDraw | null>(null)
  const [rotation, setRotation] = useState(0)
  const locked = useRef(false)
  const wheel = useQuery({
    queryKey,
    queryFn: ({ signal }) => getWheel(signal),
  })
  const pool = useMemo(
    () => wheelSectors(wheel.data?.prizes ?? []),
    [wheel.data?.prizes]
  )
  const alreadyDrawn =
    pending &&
    wheel.data?.history?.find(
      (entry) => entry.request_id === pending.request_id
    )
  const retry = alreadyDrawn ? null : pending
  const result = lastDraw ?? alreadyDrawn
  useEffect(() => {
    if (alreadyDrawn && !locked.current) {
      storePendingDraw(storageKey, null)
      setLastDraw(alreadyDrawn)
      setPending(null)
    }
  }, [alreadyDrawn, storageKey])
  const draw = useMutation({
    mutationFn: drawWheel,
    retry: false,
    meta: { errorToast: false },
    onSuccess: async (record) => {
      storePendingDraw(storageKey, null)
      setPending(null)
      setLastDraw(record)
      // A batch animates to its first recorded award. All awards are listed below.
      const hit = pool.find((sector) => sector.amount_usd === record.rewards[0])
      if (hit) {
        const destination = (360 - hit.center) % 360
        setRotation(
          (current) =>
            current +
            (reduceMotion ? 0 : 4 * 360) +
            ((destination - (current % 360) + 360) % 360)
        )
      }
      client.setQueryData<WheelState>(queryKey, (state) => {
        if (
          !state ||
          state.history.some((item) => item.request_id === record.request_id)
        ) {
          return state
        }
        return {
          ...state,
          spins: Math.max(0, state.spins - record.count),
          history: [record, ...state.history],
        }
      })
      await Promise.allSettled([
        client.invalidateQueries({ queryKey }),
        getSelf().then((response) => {
          const { auth } = useAuthStore.getState()
          if (
            auth.user?.id === userId &&
            response.success &&
            response.data?.id === userId &&
            typeof response.data.quota === 'number'
          ) {
            auth.setUser({ ...auth.user, quota: response.data.quota })
          }
        }),
      ])
    },
    onError: (error) => {
      if (isDrawRejected(error)) {
        storePendingDraw(storageKey, null)
        setPending(null)
        void client.invalidateQueries({ queryKey })
      }
    },
    onSettled: () => {
      locked.current = false
    },
  })

  const submit = (count: DrawRequest['count']) => {
    if (locked.current || (retry && retry.count !== count)) return
    const request = retry ?? { count, request_id: createWheelRequestId() }
    locked.current = true
    storePendingDraw(storageKey, request)
    setPending(request)
    draw.mutate(request)
  }

  return {
    wheel,
    pool,
    retry,
    result,
    submit,
    rotation,
    reduceMotion,
    drawing: draw.isPending,
    drawError: !alreadyDrawn && draw.isError ? draw.error : null,
  }
}
