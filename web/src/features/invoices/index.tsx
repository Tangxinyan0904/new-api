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
import { ClipboardList, FileCheck2, FileInput, ListChecks } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { ErrorState } from '@/components/error-state'
import { SectionPageLayout } from '@/components/layout'
import { LoadingState } from '@/components/loading-state'
import { TitledCard } from '@/components/ui/titled-card'
import { hasPermission } from '@/lib/admin-permissions'
import { ROLE } from '@/lib/roles'
import { useAuthStore } from '@/stores/auth-store'

import { getInvoiceSummary } from './api'
import { ApplicationForm } from './application-form'
import { InvoiceHistory } from './history'
import { InvoiceSettingsDialog } from './settings'
import { AdjustmentDialog } from './staff-actions'

export function Invoices() {
  const { t } = useTranslation()
  const id = useAuthStore((s) => s.auth.user?.id)
  const summary = useQuery({
    queryKey: ['invoices', 'summary', id],
    queryFn: getInvoiceSummary,
  })
  let application = <LoadingState />
  if (summary.data) {
    application = <ApplicationForm key={id} summary={summary.data} />
  } else if (summary.isError) {
    application = <ErrorState onRetry={() => void summary.refetch()} />
  }
  return (
    <SectionPageLayout>
      <SectionPageLayout.Title>
        {t('Invoice application')}
      </SectionPageLayout.Title>
      <SectionPageLayout.Content>
        <div className='space-y-6'>
          <div className='grid items-start gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(16rem,1fr)]'>
            {application}
            <TitledCard
              title={t('How invoicing works')}
              icon={<ListChecks aria-hidden />}
              disableHoverEffect
            >
              <ol className='space-y-5'>
                {[
                  [
                    FileInput,
                    t('Submit application'),
                    t('Enter the amount and billing details.'),
                  ],
                  [
                    ClipboardList,
                    t('Under review'),
                    t(
                      'Staff review the information and update your application.'
                    ),
                  ],
                  [
                    FileCheck2,
                    t('Download invoice'),
                    t(
                      'Find your electronic invoice in your application history.'
                    ),
                  ],
                ].map(([Icon, title, description]) => {
                  const StepIcon = Icon as typeof FileInput
                  return (
                    <li key={String(title)} className='flex gap-3'>
                      <span className='bg-muted grid size-9 shrink-0 place-items-center rounded-full'>
                        <StepIcon aria-hidden className='size-4' />
                      </span>
                      <div>
                        <strong className='text-sm'>{String(title)}</strong>
                        <p className='text-muted-foreground mt-1 text-xs'>
                          {String(description)}
                        </p>
                      </div>
                    </li>
                  )
                })}
              </ol>
            </TitledCard>
          </div>
          <InvoiceHistory
            audience='self'
            onRefresh={() => void summary.refetch()}
          />
        </div>
      </SectionPageLayout.Content>
    </SectionPageLayout>
  )
}
export function InvoiceManagement() {
  const { t } = useTranslation()
  const isRoot = useAuthStore((s) => s.auth.user?.role === ROLE.SUPER_ADMIN)
  const canWrite = useAuthStore((s) =>
    hasPermission(s.auth.user, 'invoice', 'write')
  )
  return (
    <SectionPageLayout>
      <SectionPageLayout.Title>
        {t('Invoice management')}
      </SectionPageLayout.Title>
      <SectionPageLayout.Actions>
        {isRoot && <InvoiceSettingsDialog />}
        <AdjustmentDialog canWrite={canWrite} />
      </SectionPageLayout.Actions>
      <SectionPageLayout.Content>
        <InvoiceHistory audience='admin' canWrite={canWrite} />
      </SectionPageLayout.Content>
    </SectionPageLayout>
  )
}
