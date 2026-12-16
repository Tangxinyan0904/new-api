import { useTranslation } from 'react-i18next'

import { SectionPageLayout } from '@/components/layout'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ActivityRewardTable } from '@/features/activities/components/activity-reward-table'

import { RebateApprovalsTable } from './components/rebate-approvals-table'

export function RebateApprovals() {
  const { t } = useTranslation()

  return (
    <SectionPageLayout>
      <SectionPageLayout.Title>
        {t('Activity approvals')}
      </SectionPageLayout.Title>
      <SectionPageLayout.Content>
        <Tabs defaultValue='affiliate' className='min-h-0 flex-1 gap-4'>
          <TabsList
            className='max-w-full flex-wrap group-data-horizontal/tabs:h-auto'
            aria-label={t('Activity approvals')}
          >
            <TabsTrigger value='affiliate'>{t('Rebate Approvals')}</TabsTrigger>
            <TabsTrigger value='rewards'>
              {t('Activity credit approvals')}
            </TabsTrigger>
          </TabsList>
          <TabsContent value='affiliate'>
            <RebateApprovalsTable />
          </TabsContent>
          <TabsContent value='rewards'>
            <ActivityRewardTable review />
          </TabsContent>
        </Tabs>
      </SectionPageLayout.Content>
    </SectionPageLayout>
  )
}
