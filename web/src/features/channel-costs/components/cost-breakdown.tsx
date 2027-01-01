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

import { ChevronRight, CircleHelp, History, Settings2 } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { StatusBadge } from '@/components/status-badge'
import { Button } from '@/components/ui/button'

import { useCostFormat } from '../hooks/use-cost-format'
import {
  accountBreakdown,
  upstreamName,
  type CostPanel,
  type CostReport,
  type CostRow,
} from '../lib/cost-report'
import type { ChannelUpstreamAccount } from '../types'
import {
  ChannelCostGroupSection,
  ChannelCostSource,
  type CostActions,
} from './channel-cost-group-section'
import { CostIdentity, Profit } from './cost-controls'
import { ProfitComparison } from './profit-alert'
import { BalanceWarning, TimeLeft } from './upstream-balance-section'

interface DetailsProps {
  report: CostReport
  open: (panel: CostPanel) => void
  actions: CostActions
}

export function CostBreakdown({
  report,
  open,
  actions,
  row,
}: DetailsProps & { row: CostRow }) {
  const { t } = useTranslation()
  const { money, usd, ratio, pct, rangeNames } = useCostFormat()
  const [configure, setConfigure] = useState(false)
  const group = row.mode === 'group'
  const first = row.parts[0]
  const accounts = [...accountBreakdown(row).values()].sort(
    (a, b) => b.quota - a.quota
  )
  const bill = report.bills.get(first.channel.id)
  const failure = bill?.error
  return (
    <>
      <div className='cost-three cost-well'>
        <span>
          {t('Site usage')}
          <b>{money(row.used)}</b>
        </span>
        <span>
          {t('Upstream cost')}
          <b>{money(row.cost)}</b>
        </span>
        <span>
          {t('Profit')}
          <b>
            <Profit value={row.profit} money={money} />
          </b>
        </span>
      </div>
      <div className='cost-between'>
        <span>
          {t('Profit margin')}{' '}
          <b className={row.profit < 0 ? 'cost-loss' : 'cost-profit'}>
            {pct(row.margin)}
          </b>
        </span>
        {row.estimated && (
          <StatusBadge
            label={t('Includes estimates')}
            variant='warning'
            copyable={false}
          />
        )}
        {group && (
          <Button
            size='sm'
            variant='outline'
            className='ms-auto'
            onClick={() => setConfigure(true)}
          >
            <Settings2 />
            {t('Cost source')}
          </Button>
        )}
      </div>
      {!group && (
        <>
          {failure && (
            <div className='cost-notice'>{t(failure.key, failure.params)}</div>
          )}
          <div className='cost-well grid gap-2'>
            <div className='cost-between'>
              <b>{t('Cost source')}</b>
              {first.channel.status !== 1 && (
                <StatusBadge
                  label={t('Disabled')}
                  variant='neutral'
                  copyable={false}
                />
              )}
            </div>
            <ChannelCostSource
              {...actions}
              channel={first.channel}
              bill={bill}
            />
          </div>
          {actions.settings && (row.check || (!bill && actions.canEdit)) && (
            <ProfitComparison
              row={row}
              points={actions.settings.margin_alert_points}
            />
          )}
        </>
      )}
      <div className='cost-between'>
        <h3>{group ? t('Channel details') : t('Group details')}</h3>
        <small className='ms-auto'>{rangeNames[report.range]}</small>
      </div>
      {row.parts.map((p) => {
        const nextKey = group ? String(p.channel.id) : p.group.name
        const name = group ? p.channel.name : p.group.name || t('Ungrouped')
        const sources = p.allocations
          .map((item) => report.accounts.get(item.ref))
          .map((a) => a && upstreamName(a))
          .filter(Boolean)
        const base = p.channel[report.range].base_quota
        let source = sources.join(' · ') || t('Upstream bill')
        if (p.estimated) {
          source =
            p.channel.ratio === null
              ? t('No cost ratio. Using site usage.')
              : `${t('Original usage')} ${money(base)} × ${p.channel.ratio}`
        }
        return (
          <Button
            key={nextKey}
            variant='ghost'
            className='cost-tile'
            onClick={() =>
              open({ type: group ? 'channel' : 'group', key: nextKey })
            }
          >
            <span className='cost-between'>
              <CostIdentity name={name} brand={p.group.name} />
              <small>{group ? `#${nextKey}` : ratio(p.group.ratio)}</small>
              <ChevronRight className='ms-auto' />
            </span>
            <span className='cost-three'>
              <span>
                {t('Site usage')}
                <b>{money(p.used)}</b>
              </span>
              <span>
                {p.estimated ? t('Estimated cost') : t('Allocated cost')}
                <b>{money(p.cost)}</b>
              </span>
              <span>
                {t('Profit')}
                <b>
                  <Profit value={p.profit} money={money} />
                </b>
              </span>
            </span>
            <small>{source}</small>
          </Button>
        )
      })}
      {accounts.length > 0 && (
        <>
          <h3>{t('Upstream bill breakdown')}</h3>
          <div className='cost-list'>
            {accounts.map((item) => {
              const a = report.accounts.get(item.ref)
              return (
                a && (
                  <Button
                    variant='ghost'
                    key={item.ref}
                    className='cost-lookup'
                    onClick={() => open({ type: 'account', key: item.ref })}
                  >
                    <CostIdentity
                      name={upstreamName(a)}
                      subtitle={`${a.kind} · ${usd(item.usd)} × ${item.rate}`}
                    />
                    <span className='ms-auto text-end'>
                      <b>{money(item.quota)}</b>
                      <small className='block'>
                        {row.cost > 0
                          ? pct((item.quota / row.cost) * 100)
                          : '—'}
                      </small>
                    </span>
                    <ChevronRight />
                  </Button>
                )
              )
            })}
          </div>
        </>
      )}
      <Button
        className='self-start'
        variant='link'
        onClick={() => open({ type: 'rules' })}
      >
        <CircleHelp />
        {t('Calculation rules')}
      </Button>
      {configure && (
        <Dialog
          open
          onOpenChange={setConfigure}
          title={t('Cost source')}
          contentClassName='cost-scope cost-editor sm:max-w-5xl'
        >
          <ChannelCostGroupSection
            {...actions}
            group={first.group}
            shares={report.shares}
            upstreamCosts={report.bills}
          />
        </Dialog>
      )}
    </>
  )
}

export function AccountBreakdown({
  report,
  open,
  actions,
  account: a,
}: DetailsProps & { account: ChannelUpstreamAccount }) {
  const { t } = useTranslation()
  const { money, usd, rangeNames } = useCostFormat()
  const linked = new Set(a.channel_ids.map(String))
  const lines = report.channel
    .filter((ch) => linked.has(ch.key))
    .map((ch) => ({
      ch,
      share: report.bills
        .get(Number(ch.key))
        ?.shares?.find((s) => s.account_ref === a.ref),
    }))
  const entries = lines.flatMap((l) => (l.share ? [l.share] : []))
  const amount = entries.reduce((sum, s) => sum + s[report.range].usd, 0)
  const total = entries.reduce((sum, s) => sum + s[report.range].quota, 0)
  const rates = [...new Set(entries.map((s) => s.usd_rate))]
  return (
    <>
      <div className='cost-well'>
        <div className='cost-between'>
          <small>{t('Balance')}</small>
          {a.low ? (
            <StatusBadge
              label={t('Less than a day left')}
              variant='danger'
              copyable={false}
            />
          ) : null}
        </div>
        <strong className='my-2 block text-3xl'>
          {a.missing_balance ? '—' : usd(a.balance)}
        </strong>
        <small>
          {t('Daily spend')} {a.missing_balance ? '—' : usd(a.daily_spend)} ·{' '}
          {t('Time left')} <TimeLeft account={a} />
        </small>
      </div>
      <BalanceWarning account={a} />
      {actions.canEdit && a.account_id && (
        <Button
          className='self-start'
          size='sm'
          variant='outline'
          onClick={() => actions.onManageAccount?.(a.account_id ?? '')}
        >
          <Settings2 />
          {t('Manage billing account')}
        </Button>
      )}
      <div className='cost-between'>
        <h3>{t('Upstream bill')}</h3>
        <small className='ms-auto'>{rangeNames[report.range]}</small>
      </div>
      {entries.length < a.channel_ids.length && (
        <div className='cost-notice'>
          {t('Only verified charges are included in this account breakdown.')}
        </div>
      )}
      <dl className='cost-spec'>
        <div>
          <dt>{t('Upstream bill')}</dt>
          <dd>{entries.length ? usd(amount) : '—'}</dd>
        </div>
        <div>
          <dt>{t('Conversion rate')}</dt>
          <dd>
            {rates
              .map((rate) => t('Upstream $1 = site ${{rate}}', { rate }))
              .join(', ') || '—'}
          </dd>
        </div>
        <div>
          <dt>{t('Upstream cost')}</dt>
          <dd>{entries.length ? money(total) : '—'}</dd>
        </div>
      </dl>
      <h3>{t('Linked channels')}</h3>
      <div className='cost-list'>
        {lines.map(({ ch, share }) => (
          <Button
            variant='ghost'
            className='cost-lookup'
            key={ch.key}
            onClick={() => open({ type: 'channel', key: ch.key })}
          >
            <CostIdentity name={ch.name} subtitle={`#${ch.key}`} />
            <b className='ms-auto'>
              {share ? money(share[report.range].quota) : '—'}
            </b>
            <ChevronRight />
          </Button>
        ))}
      </div>
      <Button
        variant='link'
        className='self-start'
        onClick={() => open({ type: 'records' })}
      >
        <History />
        {t('Collection history')}
      </Button>
    </>
  )
}
