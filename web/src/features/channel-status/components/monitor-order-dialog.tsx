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
import { ArrowDownNarrowWide } from 'lucide-react'
import { Reorder } from 'motion/react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { AutoGroupOrderItem } from '@/components/auto-group-order-item'
import { Dialog } from '@/components/dialog'
import { GroupMultiplierBadge } from '@/components/group-badge'
import { Button } from '@/components/ui/button'
import { handleServerError } from '@/lib/handle-server-error'

import { channelStatusQueryKeys, saveChannelStatusOrder } from '../api'
import type { ChannelStatusItem } from '../types'

export function MonitorOrderDialog(props: {
  items: ChannelStatusItem[]
  customOrder: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useTranslation()
  const client = useQueryClient()
  // Keep the draft stable across automatic refreshes, including when a
  // different administrator adds or removes a card.
  const [cards] = useState(
    () => new Map(props.items.map((item) => [String(item.id), item]))
  )
  const [ids, setIds] = useState(() => [...cards.keys()])
  const [custom, setCustom] = useState(props.customOrder)
  const save = useMutation({
    mutationFn: saveChannelStatusOrder,
    onSuccess: async (result) => {
      if (!result.success) {
        handleServerError(result)
        // A stale list needs a fresh draft on reopen. Other failures can be retried.
        if (
          result.message_key !==
          'The monitor list changed. Refresh and try again.'
        ) {
          return
        }
      }
      props.onOpenChange(false)
      await client.invalidateQueries({
        queryKey: channelStatusQueryKeys.status,
      })
    },
  })

  function reorder(next: string[]) {
    setIds(next)
    setCustom(true)
  }
  function move(index: number, direction: 'up' | 'down') {
    const to = direction === 'up' ? index - 1 : index + 1
    if (to < 0 || to >= ids.length) return
    const next = [...ids]
    next.splice(to, 0, ...next.splice(index, 1))
    reorder(next)
  }
  function priceOrder() {
    const ordered = [...cards.values()].sort(
      (a, b) =>
        (a.group_ratio ?? Infinity) - (b.group_ratio ?? Infinity) || a.id - b.id
    )
    setIds(ordered.map((item) => String(item.id)))
    setCustom(false)
  }

  return (
    <Dialog
      open
      onOpenChange={props.onOpenChange}
      title={t('Card order')}
      description={t(
        'Drag cards or use the arrows. The saved order applies to all categories.'
      )}
      contentClassName='sm:max-w-lg'
      footer={
        <>
          <Button
            type='button'
            variant='outline'
            onClick={() => props.onOpenChange(false)}
          >
            {t('Cancel')}
          </Button>
          <Button
            type='button'
            disabled={save.isPending}
            onClick={() => save.mutate(custom ? ids.map(Number) : [])}
          >
            {t('Save')}
          </Button>
        </>
      }
    >
      <div className='mb-3 flex items-center justify-between gap-2'>
        <span className='text-muted-foreground text-xs' aria-live='polite'>
          {custom ? t('Manual order') : t('Lowest multiplier first')}
        </span>
        <Button type='button' size='sm' variant='outline' onClick={priceOrder}>
          <ArrowDownNarrowWide aria-hidden />
          {t('Sort by price')}
        </Button>
      </div>
      <Reorder.Group
        axis='y'
        values={ids}
        onReorder={reorder}
        className='flex max-h-[52dvh] flex-col gap-1.5 overflow-y-auto pe-1'
        layoutScroll
      >
        {ids.map((id, index) => {
          const card = cards.get(id)
          if (!card) return null
          return (
            <AutoGroupOrderItem
              key={id}
              group={card.public_name}
              value={id}
              index={index}
              count={ids.length}
              onMove={move}
            >
              {card.group_ratio != null && (
                <GroupMultiplierBadge
                  ratio={card.group_ratio}
                  className='min-w-0 text-xs'
                />
              )}
              {!card.public_enabled && (
                <small className='text-muted-foreground'>
                  {t('Staff only')}
                </small>
              )}
            </AutoGroupOrderItem>
          )
        })}
      </Reorder.Group>
    </Dialog>
  )
}
