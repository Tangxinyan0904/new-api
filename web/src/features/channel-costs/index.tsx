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
import {
  CalendarDays,
  CircleHelp,
  Clock3,
  History,
  TriangleAlert,
  SlidersHorizontal,
  WalletCards,
} from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ErrorState } from '@/components/error-state'
import { SectionPageLayout } from '@/components/layout'
import { LoadingState } from '@/components/loading-state'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { hasPermission } from '@/lib/admin-permissions'
import { handleServerError } from '@/lib/handle-server-error'
import { useAuthStore } from '@/stores/auth-store'

import {
  channelCostQueryKeys,
  updateChannelCostRatio,
  updateMarginAlert,
  updateChannelUpstreamBilling,
} from './api'
import { BillingAccountsDialog } from './components/billing-accounts-dialog'
import type { CostActions } from './components/channel-cost-group-section'
import { ChannelCostSummary } from './components/channel-cost-summary'
import { CostSwitch } from './components/cost-controls'
import { CostDrawer } from './components/cost-drawer'
import { CostLedger, type LedgerFilter } from './components/cost-ledger'
import { CostTrend } from './components/cost-trend'
import {
  ProfitAlertBanner,
  ProfitAlertSettings,
} from './components/profit-alert'
import { UpstreamBalanceSection } from './components/upstream-balance-section'
import { useCostFormat } from './hooks/use-cost-format'
import {
  awaitingCollection,
  useCostDashboard,
  type PendingCollection,
} from './hooks/use-upstream-report'
import { CHANNEL_COST_RANGES } from './lib/channel-cost-math'
import { buildCostReport, type CostPanel } from './lib/cost-report'
import type { ApiResponse, ChannelCostRange } from './types'

import './costs.css'

export function ChannelCosts() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const user = useAuthStore((state) => state.auth.user)
  const canEdit = hasPermission(user, 'channel_cost', 'write')
  const { rangeNames, clock, date } = useCostFormat()
  const [manageAccount, setManageAccount] = useState<string | null>(null)
  const [panels, setPanels] = useState<CostPanel[]>([])
  const [range, setRange] = useState<ChannelCostRange>('today')
  const [filter, setFilter] = useState<LedgerFilter>({
    mode: 'group',
    term: '',
    loss: false,
    alerts: false,
  })
  const [alertSettings, setAlertSettings] = useState(false)
  const ledger = useRef<HTMLDivElement>(null)
  const [pending, setPending] = useState<PendingCollection>()
  const query = useCostDashboard(pending)
  const stats = query.data
  const snapshot = stats?.snapshot
  const report = useMemo(
    () =>
      stats?.snapshot
        ? buildCostReport(stats.groups, stats.upstream, range, stats.settings)
        : null,
    [stats, range]
  )
  const panel = panels.at(-1)
  const open = (next: CostPanel) =>
    setPanels((prev) => [...prev.slice(-12), next])
  const delayed = snapshot && Date.now() > (snapshot.next_at + 300) * 1000
  const edited = snapshot && awaitingCollection(snapshot, pending)
  const failed = snapshot?.runs[0]?.accounts.filter((a) => a.error).length ?? 0

  let notice = ''
  if (query.isError || delayed) {
    notice = t(
      'Showing the last saved report. Check the collection time before using these figures.'
    )
  } else if (edited) {
    notice = t('Settings saved. Totals will update after collection.')
  } else if (failed > 0) {
    notice = t(
      'Unverified channel costs use estimates. Balances keep the last successful reading when available.'
    )
  }

  const save = async (
    request: Promise<ApiResponse>,
    recollect = true
  ): Promise<boolean> => {
    try {
      const result = await request
      if (!result.success) {
        handleServerError(result)
        return false
      }
      if (recollect && snapshot) {
        setPending({
          previousFinish: snapshot.finished_at,
          requestedAt: Date.now(),
        })
      }
      toast.success(t('Saved successfully'))
      await queryClient.invalidateQueries({
        queryKey: channelCostQueryKeys.all,
      })
      return true
    } catch (error) {
      handleServerError(error)
      return false
    }
  }
  const actions: CostActions = {
    canEdit,
    settings: stats?.settings,
    onManageAccount: canEdit ? setManageAccount : undefined,
    onSaveRatio: (channelId, ratio) =>
      save(updateChannelCostRatio(channelId, ratio)),
    onSaveUpstream: (channelId, input) =>
      save(updateChannelUpstreamBilling(channelId, input)),
  }

  return (
    <SectionPageLayout className='cost-scope cost-dashboard'>
      <SectionPageLayout.Title>{t('Cost Statistics')}</SectionPageLayout.Title>
      <SectionPageLayout.Actions>
        {snapshot && (
          <Button
            variant='ghost'
            size='sm'
            onClick={() => open({ type: 'rules' })}
            aria-label={t('Calculation rules')}
          >
            <CircleHelp />
            <span className='hidden sm:inline'>{t('Calculation rules')}</span>
          </Button>
        )}
        {canEdit && stats?.settings && (
          <Button
            variant='ghost'
            size='sm'
            aria-label={t('Profit alerts')}
            title={t('Profit alerts')}
            onClick={() => setAlertSettings(true)}
          >
            <SlidersHorizontal />
            <span className='hidden md:inline'>{t('Profit alerts')}</span>
          </Button>
        )}
        {(canEdit || snapshot) && (
          <Button
            size='sm'
            className='cost-primary'
            onClick={() =>
              canEdit ? setManageAccount('') : open({ type: 'accounts' })
            }
          >
            <WalletCards />
            {t('Upstream billing accounts')}
          </Button>
        )}
      </SectionPageLayout.Actions>
      <SectionPageLayout.Content>
        {query.isError && !stats && (
          <ErrorState
            title={t('Failed to load cost statistics')}
            onRetry={() => void query.refetch()}
          />
        )}
        {!query.isError && !snapshot && (
          <LoadingState
            message={
              stats ? t('Preparing the first cost report…') : t('Loading…')
            }
          />
        )}
        {snapshot && report && (
          <div className='cost-content'>
            <div className='cost-period'>
              <CostSwitch
                label={t('Date range')}
                value={range}
                onChange={setRange}
                options={CHANNEL_COST_RANGES.map((key) => [
                  key,
                  rangeNames[key],
                ])}
              />
              <span className='cost-date'>
                <CalendarDays size={15} />
                {date(snapshot.today_start, range)}
              </span>
              <div className='cost-sync'>
                <i
                  className={
                    delayed || failed || query.isError
                      ? 'cost-warn'
                      : 'cost-profit'
                  }
                />
                <span>
                  {delayed
                    ? t('Collection delayed')
                    : t('Automatic collection')}
                </span>
                <small>{t('Every 5 minutes')}</small>
                <small>
                  {t('Updated at {{time}}', {
                    time: clock(snapshot.finished_at),
                  })}
                </small>
                <Button
                  variant='link'
                  size='xs'
                  onClick={() => open({ type: 'records' })}
                >
                  <History />
                  {t('Collection history')}
                  {failed > 0 && <b className='cost-warn'>{failed}</b>}
                </Button>
              </div>
            </div>
            {!stats.log_consume_enabled && (
              <Alert>
                <TriangleAlert />
                <AlertDescription>
                  {t(
                    'Consumption logging is turned off, so new usage is not counted. Turn it on in system settings to keep these figures up to date.'
                  )}
                </AlertDescription>
              </Alert>
            )}
            {notice && (
              <div className='cost-notice' role='status'>
                {notice}
              </div>
            )}
            <ProfitAlertBanner
              rows={report.alerts}
              show={() => {
                setFilter({
                  mode: 'channel',
                  loss: false,
                  alerts: true,
                  term: '',
                })
                ledger.current?.scrollIntoView({ block: 'start' })
              }}
            />
            <ChannelCostSummary
              report={report}
              previous={snapshot.comparison[range]}
            />
            <div className='cost-overview'>
              <CostTrend points={snapshot.series[range]} range={range} />
              <UpstreamBalanceSection
                report={report}
                open={open}
                manage={actions.onManageAccount}
              />
            </div>
            <CostLedger
              report={report}
              open={open}
              filter={filter}
              setFilter={setFilter}
              ref={ledger}
            />
            <footer className='cost-bottom'>
              <Clock3 size={14} />
              {t('Beijing time')}
              <span>·</span>
              {t('Balances show the latest reading')}
              <Button
                size='xs'
                variant='link'
                onClick={() => open({ type: 'rules' })}
              >
                {t('Calculation rules')}
              </Button>
            </footer>
            {panel && (
              <CostDrawer
                panel={panel}
                snapshot={snapshot}
                report={report}
                actions={actions}
                open={open}
                close={() => setPanels([])}
                back={
                  panels.length > 1
                    ? () => setPanels((p) => p.slice(0, -1))
                    : undefined
                }
              />
            )}
          </div>
        )}
        {canEdit && alertSettings && stats?.settings && (
          <ProfitAlertSettings
            points={stats.settings.margin_alert_points}
            close={() => setAlertSettings(false)}
            save={(points) => save(updateMarginAlert(points), false)}
          />
        )}
        {canEdit && manageAccount !== null && (
          <BillingAccountsDialog
            initialId={manageAccount}
            onClose={() => setManageAccount(null)}
            groups={stats?.groups ?? []}
            availableChannels={stats?.available_channels}
            save={save}
          />
        )}
      </SectionPageLayout.Content>
    </SectionPageLayout>
  )
}
