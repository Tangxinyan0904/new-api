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

import { ArrowLeft, ChevronRight, History } from 'lucide-react'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { EmptyState } from '@/components/empty-state'
import { StatusBadge } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from '@/components/ui/sheet'

import { useCostFormat } from '../hooks/use-cost-format'
import {
  upstreamName,
  type CostPanel,
  type CostReport,
} from '../lib/cost-report'
import type { CostSnapshot } from '../types'
import type { CostActions } from './channel-cost-group-section'
import { AccountBreakdown, CostBreakdown } from './cost-breakdown'
import { CostIdentity } from './cost-controls'
import { UpstreamAccounts } from './upstream-balance-section'

interface CostDrawerProps {
  panel: CostPanel
  report: CostReport
  snapshot: CostSnapshot
  actions: CostActions
  open: (p: CostPanel) => void
  back?: () => void
  close: () => void
}

function CollectionHistory({
  snapshot,
  report,
  open,
}: Pick<CostDrawerProps, 'snapshot' | 'report' | 'open'>) {
  const { t } = useTranslation()
  const { clock, stamp, tick, number } = useCostFormat()
  const [selected, setSelected] = useState<number>()
  const run =
    snapshot.runs.find((r) => r.finished_at === selected) ?? snapshot.runs[0]
  if (!run) return <EmptyState title={t('No data')} />
  const failed = run.accounts.filter((a) => a.error).length
  return (
    <>
      <div className='cost-well cost-three'>
        <span>
          {t('Last update')}
          <b>{clock(snapshot.finished_at)}</b>
        </span>
        <span>
          {t('Next collection')}
          <b>{clock(snapshot.next_at)}</b>
        </span>
        <span>
          {t('Interval')}
          <b>{t('5 minutes')}</b>
        </span>
      </div>
      <div className='cost-between'>
        <h3>{t('Recent collections')}</h3>
        <small className='ms-auto'>{t('Beijing time')}</small>
      </div>
      <div className='cost-history'>
        {snapshot.runs.map((r) => (
          <Button
            key={`${r.started_at}-${r.finished_at}`}
            size='sm'
            variant='ghost'
            title={stamp(r.finished_at)}
            aria-pressed={r === run}
            onClick={() => setSelected(r.finished_at)}
          >
            <i
              className={
                r.accounts.some((a) => a.error) ? 'cost-warn' : 'cost-profit'
              }
            />
            {tick(r.finished_at, 'today')}
          </Button>
        ))}
      </div>
      <div className='cost-between'>
        <h3>{stamp(run.finished_at)}</h3>
        <StatusBadge
          copyable={false}
          label={failed ? t('Partial failure') : t('Success')}
          variant={failed ? 'warning' : 'success'}
        />
      </div>
      <small>
        {t('Accounts synced')} {run.accounts.length - failed}/
        {run.accounts.length} · {t('Duration')}{' '}
        {number(run.finished_at - run.started_at)}s
      </small>
      {failed > 0 && (
        <div className='cost-notice'>
          {t(
            'Unverified channel costs use estimates. Balances keep the last successful reading when available.'
          )}
        </div>
      )}
      {run.accounts.length > 0 && (
        <div className='cost-list'>
          {run.accounts.map((a) => (
            <Button
              key={a.ref}
              variant='ghost'
              className='cost-lookup'
              disabled={!report.accounts.has(a.ref)}
              onClick={() => open({ type: 'account', key: a.ref })}
            >
              <CostIdentity name={a.name || a.kind} subtitle={a.kind} />
              <span
                className={`ms-auto max-w-[55%] text-end ${
                  a.error ? 'cost-warn' : 'cost-profit'
                }`}
              >
                {a.error ? t(a.error.key, a.error.params) : t('Synced')}
                {a.error && a.last_success_at && (
                  <small className='block'>
                    {t('Last update')} {stamp(a.last_success_at)}
                  </small>
                )}
              </span>
              <ChevronRight />
            </Button>
          ))}
        </div>
      )}
    </>
  )
}

function CalculationRules({
  report,
  open,
}: Pick<CostDrawerProps, 'report' | 'open'>) {
  const { t } = useTranslation()
  const { money } = useCostFormat()
  return (
    <>
      <dl className='cost-spec'>
        <div>
          <dt>{t('Verified bills')}</dt>
          <dd>{money(report.total.cost - report.estimate)}</dd>
        </div>
        <div>
          <dt>{t('Estimated cost')}</dt>
          <dd>{money(report.estimate)}</dd>
        </div>
        <div>
          <dt>{t('Upstream cost')}</dt>
          <dd>{money(report.total.cost)}</dd>
        </div>
      </dl>
      {[
        [
          t('Site usage'),
          t(
            'Usage is net of refunds. Profit is usage minus cost. Profit margin is profit divided by usage.'
          ),
        ],
        [
          t('Estimated cost'),
          t(
            'When no bill is available, original usage is multiplied by the channel cost ratio. Without a ratio, site usage counts as cost.'
          ),
        ],
        [
          t('Expected cost ratio'),
          t(
            'Expected cost uses the current upstream group rate converted at the account’s dollar rate. A manual ratio takes priority. The actual bill stays unchanged.'
          ),
        ],
        [
          t('Allocated cost'),
          t(
            'Charges are matched by key and converted at each account’s rate. The channel total is split by original usage across groups, or equally if there is no usage.'
          ),
        ],
        [
          t('Beijing time'),
          t(
            'The last 7 days include today. Partial periods are compared with the same time in the previous period. Balances always show the latest reading.'
          ),
        ],
      ].map(([title, desc]) => (
        <div key={title}>
          <h3>{title}</h3>
          <p className='mt-1 leading-relaxed'>{desc}</p>
        </div>
      ))}
      <Button
        className='self-start'
        variant='link'
        onClick={() => open({ type: 'records' })}
      >
        <History />
        {t('Collection history')}
      </Button>
    </>
  )
}

export function CostDrawer({
  panel,
  report,
  snapshot,
  actions,
  open,
  close,
  back,
}: CostDrawerProps) {
  const { t } = useTranslation()
  const titleRef = useRef<HTMLHeadingElement>(null)
  const { rangeNames, date, ratio } = useCostFormat()
  const row =
    panel.type === 'group' || panel.type === 'channel'
      ? report[panel.type].find((item) => item.key === panel.key)
      : undefined
  const account =
    panel.type === 'account' ? report.accounts.get(panel.key) : undefined
  let heading = t('Details')
  let description = `${rangeNames[report.range]} · ${date(snapshot.today_start, report.range)}`
  let body = <EmptyState title={t('No data')} />
  if (row) {
    heading = row.name || t('Ungrouped')
    description += ` · ${
      row.mode === 'group'
        ? `${t('Group ratio')} ${ratio(row.parts[0].group.ratio)}`
        : `#${row.key}`
    }`
    body = (
      <CostBreakdown
        key={row.mode + row.key}
        report={report}
        open={open}
        actions={actions}
        row={row}
      />
    )
  } else if (account) {
    heading = upstreamName(account)
    description = `${account.kind} · ${account.base_url}`
    body = (
      <AccountBreakdown
        account={account}
        report={report}
        open={open}
        actions={actions}
      />
    )
  } else if (panel.type === 'accounts') {
    heading = t('Upstream billing accounts')
    description = t(
      'Sorted by time left. Balances and daily spend are in upstream dollars.'
    )
    body = (
      <UpstreamAccounts
        report={report}
        open={open}
        manage={actions.onManageAccount}
      />
    )
  } else if (panel.type === 'rules') {
    heading = t('Calculation rules')
    body = <CalculationRules report={report} open={open} />
  } else if (panel.type === 'records') {
    heading = t('Collection history')
    description = t(
      'The server collects data every 5 minutes, even when this page is closed. Viewing saved results never contacts upstreams.'
    )
    body = <CollectionHistory snapshot={snapshot} report={report} open={open} />
  }
  return (
    <Sheet
      open
      onOpenChange={(value) => {
        if (!value) close()
      }}
    >
      <SheetContent
        initialFocus={titleRef}
        className='cost-scope cost-drawer w-full sm:max-w-lg'
      >
        <SheetHeader className='pe-12'>
          <SheetTitle
            ref={titleRef}
            tabIndex={-1}
            className='flex items-center gap-2 outline-none'
          >
            {back && (
              <Button
                size='icon-sm'
                variant='ghost'
                aria-label={t('Back')}
                onClick={back}
              >
                <ArrowLeft />
              </Button>
            )}
            {row || account ? <CostIdentity name={heading} /> : heading}
          </SheetTitle>
          <SheetDescription>{description}</SheetDescription>
        </SheetHeader>
        <div
          key={panel.type + ('key' in panel ? panel.key : '')}
          className='cost-body'
        >
          {body}
        </div>
      </SheetContent>
    </Sheet>
  )
}
