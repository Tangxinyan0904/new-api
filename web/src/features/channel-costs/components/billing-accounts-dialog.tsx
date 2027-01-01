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
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { Dialog } from '@/components/dialog'
import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Button } from '@/components/ui/button'

import {
  channelCostQueryKeys,
  getBillingAccounts,
  deleteBillingAccount,
  saveBillingAccount,
} from '../api'
import type {
  ApiResponse,
  ChannelCostGroup,
  SharedBillingAccount,
} from '../types'
import { BillingAccountEditor } from './billing-account-editor'

interface BillingAccountsProps {
  initialId: string
  availableChannels?: { id: number; name: string }[]
  groups: ChannelCostGroup[]
  onClose: () => void
  save: (request: Promise<ApiResponse>) => Promise<boolean>
}

export function BillingAccountsDialog(props: BillingAccountsProps) {
  const { t } = useTranslation()
  const query = useQuery({
    queryKey: channelCostQueryKeys.accounts,
    queryFn: getBillingAccounts,
  })
  if (query.data) {
    return <BillingAccountManager {...props} accounts={query.data} />
  }
  return (
    <Dialog
      contentClassName='cost-scope cost-editor'
      open
      onOpenChange={(open) => {
        if (!open) props.onClose()
      }}
      title={t('Upstream billing accounts')}
    >
      {query.isError ? (
        <ErrorState onRetry={() => void query.refetch()} />
      ) : (
        <LoadingState />
      )}
    </Dialog>
  )
}

function BillingAccountManager(
  props: BillingAccountsProps & { accounts: SharedBillingAccount[] }
) {
  const { t } = useTranslation()
  const [edit, setEdit] = useState<SharedBillingAccount | null | undefined>(
    () => props.accounts.find((a) => a.id === props.initialId)
  )
  const [deleting, setDeleting] = useState<SharedBillingAccount | null>(null)
  const [pending, setPending] = useState(false)
  const channels = useMemo(() => {
    if (props.availableChannels) return props.availableChannels
    const result = new Map<number, { id: number; name: string }>()
    for (const group of props.groups) {
      for (const ch of group.channels) {
        result.set(ch.id, { id: ch.id, name: ch.name })
      }
    }
    return [...result.values()].sort((a, b) => a.id - b.id)
  }, [props.groups, props.availableChannels])
  if (edit !== undefined) {
    return (
      <BillingAccountEditor
        key={edit?.id ?? 'new'}
        account={edit}
        accounts={props.accounts}
        channels={channels}
        onBack={() => setEdit(undefined)}
        onSave={(v) => props.save(saveBillingAccount(edit?.id, v))}
      />
    )
  }
  const add = (
    <Button onClick={() => setEdit(null)}>{t('Add billing account')}</Button>
  )
  return (
    <>
      <Dialog
        contentClassName='cost-scope cost-editor'
        open
        onOpenChange={(open) => {
          if (!open) props.onClose()
        }}
        title={t('Upstream billing accounts')}
        description={t(
          'A shared key is counted once per billing account. Its cost is split equally among the channels using it.'
        )}
        footer={props.accounts.length ? add : undefined}
      >
        {props.accounts.length === 0 ? (
          <EmptyState title={t('No billing accounts yet')} action={add} />
        ) : (
          <ul className='divide-y'>
            {props.accounts.map((a) => (
              <li
                key={a.id}
                className='flex flex-wrap items-center justify-between gap-3 py-3'
              >
                <div className='min-w-0 flex-1'>
                  <p className='text-sm font-semibold break-words'>{a.name}</p>
                  <p className='text-muted-foreground text-xs break-all'>
                    {a.kind === 'newapi' ? 'New API' : 'Sub2API'} ·{' '}
                    {a.panel_url}
                  </p>
                  <p className='text-muted-foreground text-xs'>
                    {t('Channels')}:{' '}
                    {a.channel_ids.length
                      ? a.channel_ids.map((id) => `#${id}`).join(', ')
                      : t('None')}
                  </p>
                </div>
                <div className='flex gap-1'>
                  <Button
                    type='button'
                    variant='outline'
                    size='sm'
                    aria-label={`${t('Edit')} ${a.name}`}
                    onClick={() => setEdit(a)}
                  >
                    {t('Edit')}
                    <span className='sr-only'> {a.name}</span>
                  </Button>
                  <Button
                    type='button'
                    variant='ghost'
                    size='sm'
                    className='text-destructive'
                    aria-label={`${t('Delete')} ${a.name}`}
                    onClick={() => setDeleting(a)}
                  >
                    {t('Delete')}
                    <span className='sr-only'> {a.name}</span>
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Dialog>
      {deleting && (
        <ConfirmDialog
          open
          destructive
          title={t('Delete billing account?')}
          desc={t(
            'Removing {{name}} restores the previous cost settings for its channels.',
            { name: deleting.name }
          )}
          isLoading={pending}
          confirmText={t('Delete')}
          onOpenChange={(open) => {
            if (!open && !pending) setDeleting(null)
          }}
          handleConfirm={async () => {
            setPending(true)
            try {
              if (await props.save(deleteBillingAccount(deleting))) {
                setDeleting(null)
              }
            } finally {
              setPending(false)
            }
          }}
        />
      )}
    </>
  )
}
