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
import { RotateCcw } from 'lucide-react'
import { useContext, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { TruncatedText } from '@/components/truncated-text'
import { Button } from '@/components/ui/button'
import { hasPermission } from '@/lib/admin-permissions'
import { formatQuotaWithCurrency, getCurrencyLabel } from '@/lib/currency'
import { handleServerError } from '@/lib/handle-server-error'
import { useAuthStore } from '@/stores/auth-store'

import { resetChannelUsageCounter } from '../api'
import { channelsQueryKeys, isTagAggregateRow } from '../lib'
import type { Channel } from '../types'
import { ChannelRowActionsLayoutContext } from './channel-row-actions-context'
import { useChannels } from './channels-provider'

function ResetUsageCounterDialog(props: {
  channelId: number
  channelName: string
  trigger: React.RefObject<HTMLButtonElement | null>
  onClose: () => void
}) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const reset = useMutation({
    mutationFn: resetChannelUsageCounter,
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: channelsQueryKeys.lists(),
      })
      props.onClose()
      toast.success(t('Usage counter reset'))
    },
    onError: (error) => handleServerError(error),
  })

  return (
    <ConfirmDialog
      open
      title={t('Reset usage counter')}
      desc={t('Start counting usage for {{name}} from zero?', {
        name: props.channelName,
      })}
      confirmText={t('Reset')}
      isLoading={reset.isPending}
      onOpenChange={(open) => {
        if (!open && !reset.isPending) props.onClose()
      }}
      handleConfirm={() => reset.mutate(props.channelId)}
      finalFocus={props.trigger}
    />
  )
}

export function ChannelUsageCounterCell({ channel }: { channel: Channel }) {
  const { t } = useTranslation()
  const { sensitiveVisible } = useChannels()
  const showSymbol = useContext(ChannelRowActionsLayoutContext) !== 'card'
  const canOperate = useAuthStore((state) =>
    hasPermission(state.auth.user, 'channel', 'operate')
  )
  const [confirming, setConfirming] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const canReset = canOperate && !isTagAggregateRow(channel)
  const suffix = getCurrencyLabel() === 'Tokens' ? ' Tokens' : ''
  const amount = sensitiveVisible
    ? formatQuotaWithCurrency(channel.usage_since_reset ?? 0, {
        showSymbol,
        abbreviate: false,
      }) + suffix
    : '••••'

  return (
    <div className='flex min-w-0 items-center gap-1'>
      <TruncatedText text={amount} className='text-sm tabular-nums' />
      {canReset && (
        <Button
          ref={trigger}
          variant='ghost'
          size='icon-xs'
          className='text-muted-foreground hover:text-foreground shrink-0'
          aria-label={t('Reset usage counter')}
          title={t('Reset usage counter')}
          aria-haspopup='dialog'
          onClick={() => setConfirming(true)}
        >
          <RotateCcw aria-hidden />
        </Button>
      )}
      {canReset && confirming && (
        <ResetUsageCounterDialog
          channelId={channel.id}
          channelName={sensitiveVisible ? channel.name : '••••'}
          trigger={trigger}
          onClose={() => setConfirming(false)}
        />
      )}
    </div>
  )
}
