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

import { ChevronRight, Settings2, WalletCards } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/empty-state'
import { StatusBadge } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'

import { useCostFormat } from '../hooks/use-cost-format'
import {
  upstreamName,
  type CostPanel,
  type CostReport,
} from '../lib/cost-report'
import type { ChannelUpstreamAccount } from '../types'
import { CostIdentity, CostSearch, CostSwitch } from './cost-controls'

export function TimeLeft({ account }: { account: ChannelUpstreamAccount }) {
  const { t } = useTranslation()
  const { number } = useCostFormat()
  if (account.missing_balance) return <>—</>
  if (account.balance <= 0) {
    return <span className='cost-loss'>{t('Used up')}</span>
  }
  const days = account.days_left
  if (days == null) return <span>{t('No recent spending')}</span>
  let color = days < 3 ? 'cost-warn' : 'cost-profit'
  if (days < 1) color = 'cost-loss'
  return (
    <span className={`cost-time ${color}`}>
      {days < 1
        ? t('{{hours}} hours', { hours: number(Math.round(days * 240) / 10) })
        : t('{{days}} days', { days: number(Math.round(days * 10) / 10) })}
    </span>
  )
}

export function BalanceWarning({
  account,
}: {
  account: ChannelUpstreamAccount
}) {
  const { t } = useTranslation()
  const { stamp } = useCostFormat()
  if (!account.error) return null
  return (
    <div className='cost-notice' role='status'>
      {t(account.error.key, account.error.params)}{' '}
      {account.last_success_at && !account.missing_balance
        ? t('Last known balance from {{time}}.', {
            time: stamp(account.last_success_at),
          })
        : t('Balance unavailable')}
    </div>
  )
}

interface BalanceProps {
  report: CostReport
  open: (panel: CostPanel) => void
  manage?: (id: string) => void
}

export function UpstreamBalanceSection({ report, open, manage }: BalanceProps) {
  const { t } = useTranslation()
  const { usd } = useCostFormat()
  const accounts = [...report.accounts.values()]
  const low = accounts.filter((a) => a.low).length
  return (
    <Card className='cost-balances cost-block'>
      <div className='cost-between'>
        <h3>{t('Upstream balances')}</h3>
        {low > 0 && (
          <StatusBadge
            label={t('{{count}} under 1 day', { count: low })}
            variant='warning'
            copyable={false}
          />
        )}
        <Button
          size='xs'
          variant='link'
          className='ms-auto'
          onClick={() => open({ type: 'accounts' })}
        >
          {t('All')} {accounts.length}
          <ChevronRight aria-hidden='true' />
        </Button>
      </div>
      {accounts.length === 0 ? (
        <div className='cost-empty'>
          <EmptyState title={t('No billing accounts yet')} />
          {manage && (
            <Button variant='outline' size='sm' onClick={() => manage('')}>
              <WalletCards />
              {t('Upstream billing accounts')}
            </Button>
          )}
        </div>
      ) : (
        <>
          <div className='cost-balrow cost-labels'>
            <span>{t('Upstream account')}</span>
            <span>{t('Balance')}</span>
            <span>{t('Time left')}</span>
          </div>
          {accounts.slice(0, 4).map((a) => (
            <Button
              size='sm'
              variant='ghost'
              key={a.ref}
              className='cost-balrow'
              onClick={() => open({ type: 'account', key: a.ref })}
            >
              <CostIdentity
                name={upstreamName(a)}
                subtitle={
                  <>
                    {a.kind === 'newapi' ? 'New API' : 'Sub2API'} ·{' '}
                    {a.error ? (
                      <span className='cost-warn'>
                        {a.missing_balance
                          ? t('Unavailable')
                          : t('Last known balance')}
                      </span>
                    ) : (
                      t('{{count}} channels', { count: a.channel_ids.length })
                    )}
                  </>
                }
              />
              <b>{a.missing_balance ? '—' : usd(a.balance)}</b>
              <span>
                <TimeLeft account={a} />
              </span>
              <ChevronRight aria-hidden='true' />
            </Button>
          ))}
        </>
      )}
    </Card>
  )
}

export function UpstreamAccounts({ report, open, manage }: BalanceProps) {
  const { t } = useTranslation()
  const { usd } = useCostFormat()
  const [term, setTerm] = useState('')
  const [filter, setFilter] = useState<'all' | 'low'>('all')
  const channels = new Map(report.channel.map((c) => [c.key, c.name]))
  const accounts = [...report.accounts.values()]
  const low = accounts.filter((a) => a.low)
  const visible = (filter === 'low' ? low : accounts).filter((a) =>
    [
      a.account_name,
      a.base_url,
      a.kind,
      ...a.channel_ids.map((id) => channels.get(String(id))),
    ]
      .join(' ')
      .toLowerCase()
      .includes(term.trim().toLowerCase())
  )
  return (
    <>
      {manage && (
        <Button
          className='cost-primary self-start'
          size='sm'
          onClick={() => manage('')}
        >
          <Settings2 />
          {t('Manage billing accounts')}
        </Button>
      )}
      <CostSearch
        label={t('Search accounts, panels or channels')}
        value={term}
        onChange={setTerm}
      />
      <CostSwitch
        label={t('Upstream balances')}
        value={filter}
        onChange={setFilter}
        options={[
          ['all', `${t('All')} ${accounts.length}`],
          ['low', `${t('Less than a day left')} ${low.length}`],
        ]}
      />
      {visible.map((a) => (
        <div className='cost-account' key={a.ref}>
          <Button
            className='cost-tile'
            variant='ghost'
            onClick={() => open({ type: 'account', key: a.ref })}
          >
            <span className='cost-between'>
              <CostIdentity name={upstreamName(a)} />
              <small>{a.kind === 'newapi' ? 'New API' : 'Sub2API'}</small>
              <ChevronRight aria-hidden='true' className='ms-auto' />
            </span>
            <span className='cost-three'>
              <span>
                {t('Balance')}
                <b>{a.missing_balance ? '—' : usd(a.balance)}</b>
              </span>
              <span>
                {t('Daily spend')}
                <b>{a.missing_balance ? '—' : usd(a.daily_spend)}</b>
              </span>
              <span>
                {t('Time left')}
                <b>
                  <TimeLeft account={a} />
                </b>
              </span>
            </span>
            <small>
              {a.base_url} ·{' '}
              {a.channel_ids
                .map((id) => channels.get(String(id)) || `#${id}`)
                .join(', ')}
            </small>
          </Button>
          <BalanceWarning account={a} />
        </div>
      ))}
      {visible.length === 0 && (
        <EmptyState
          title={
            accounts.length ? t('No results') : t('No billing accounts yet')
          }
        />
      )}
      <small>
        {t(
          'Time left = balance ÷ average daily spend since the start of yesterday. Amounts are in upstream dollars.'
        )}
      </small>
    </>
  )
}
