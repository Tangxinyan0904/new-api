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

import { TriangleAlert } from 'lucide-react'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { StaticDataTable } from '@/components/data-table'
import { Dialog } from '@/components/dialog'
import { Button } from '@/components/ui/button'
import {
  InputGroup,
  InputGroupInput,
  InputGroupAddon,
} from '@/components/ui/input-group'
import { Label } from '@/components/ui/label'

import { useCostFormat } from '../hooks/use-cost-format'
import type { CostRow } from '../lib/cost-report'

export function ProfitAlertSettings({
  points,
  close,
  save,
}: {
  points: number
  close: () => void
  save: (points: number) => Promise<boolean>
}) {
  const { t } = useTranslation()
  const id = useId()
  const [text, setText] = useState(String(points))
  const [saving, setSaving] = useState(false)
  const next = Number(text)
  const valid = Number.isFinite(next) && next > 0
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) close()
      }}
      contentClassName='cost-scope cost-editor sm:max-w-md'
      title={t('Profit alerts')}
      description={t(
        'A channel is flagged when its actual margin falls short of its expected margin by at least the threshold.'
      )}
      footer={
        <>
          <Button variant='outline' disabled={saving} onClick={close}>
            {t('Cancel')}
          </Button>
          <Button
            form={id}
            type='submit'
            disabled={!valid || saving || next === points}
          >
            {t('Save')}
          </Button>
        </>
      }
    >
      <form
        className='grid gap-3'
        id={id}
        onSubmit={async (event) => {
          event.preventDefault()
          if (!valid || saving || next === points) return
          setSaving(true)
          if (await save(next)) close()
          else setSaving(false)
        }}
      >
        <Label htmlFor={`${id}-points`}>
          {t('Margin shortfall threshold')}
        </Label>
        <InputGroup>
          <InputGroupInput
            type='number'
            id={`${id}-points`}
            step='any'
            inputMode='decimal'
            value={text}
            disabled={saving}
            aria-invalid={!valid}
            onChange={(e) => setText(e.target.value)}
          />
          <InputGroupAddon align='inline-end'>
            {t('Percentage points')}
          </InputGroupAddon>
        </InputGroup>
        {!valid && (
          <span role='alert' className='cost-loss'>
            {t('Enter a positive threshold.')}
          </span>
        )}
        <p>
          {t(
            'The expected cost ratio is the upstream group rate times the dollar conversion rate. A manual ratio overrides it until cleared.'
          )}
        </p>
        <small>
          {t(
            'Only channels with a verified bill and positive net usage are compared. Alerts appear only on this page.'
          )}
        </small>
      </form>
    </Dialog>
  )
}

export function ProfitAlertBanner({
  rows,
  show,
}: {
  rows: CostRow[]
  show: () => void
}) {
  const { t } = useTranslation()
  const { pct, number } = useCostFormat()
  const first = rows[0]
  if (!first?.check || first.check.shortfall === null) return null
  return (
    <div className='cost-warning' role='status'>
      <TriangleAlert aria-hidden='true' size={16} />
      <b>
        {t('{{count}} channels below expected margin', { count: rows.length })}
      </b>
      <span>
        <span className='cost-flag-name'>{first.name}</span>{' '}
        {t('Expected {{expected}}, actual {{actual}}, short by {{points}} pp', {
          expected: pct(first.check.expectedMargin),
          actual: pct(first.margin),
          points: number(first.check.shortfall),
        })}
      </span>
      <Button variant='link' size='xs' onClick={show}>
        {t('View anomalies')}
      </Button>
    </div>
  )
}

export function ProfitComparison({
  row,
  points,
}: {
  row: CostRow
  points: number
}) {
  const { t } = useTranslation()
  const { money, pct, number } = useCostFormat()
  const check = row.check
  if (!check) {
    return (
      <small>
        {t('Enter a cost ratio to compare expected and actual profit.')}
      </small>
    )
  }
  const verified = !row.estimated
  const rows = [
    {
      name: t('Upstream cost'),
      expected: money(check.expectedCost),
      actual: money(row.cost),
    },
    {
      name: t('Profit'),
      expected: money(check.expectedProfit),
      actual: money(row.profit),
    },
    {
      name: t('Profit margin'),
      expected: pct(check.expectedMargin),
      actual: pct(row.margin),
    },
  ]
  let message = t('No positive net usage to compare.')
  if (!verified) {
    message = t('No verified bill. Expected profit is shown without an alert.')
  } else if (check.shortfall !== null) {
    message = t(
      'Actual minus expected is {{gap}} pp. The alert threshold is {{threshold}} pp.',
      {
        gap: number(-check.shortfall || 0),
        threshold: number(points),
      }
    )
  }
  return (
    <div className='cost-comparison'>
      <h3>{t('Profit comparison')}</h3>
      <StaticDataTable
        data={rows}
        getRowKey={(r) => r.name}
        columns={[
          { id: 'key', header: t('Metric'), cell: (r) => r.name },
          { id: 'estimate', header: t('Expected'), cell: (r) => r.expected },
          {
            id: 'actual',
            header: t('Actual'),
            cell: (r) => (verified ? r.actual : '—'),
          },
        ]}
      />
      <span className={check.alert ? 'cost-notice' : ''}>{message}</span>
    </div>
  )
}
