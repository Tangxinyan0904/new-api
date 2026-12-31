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
import { zodResolver } from '@hookform/resolvers/zod'
import { useQueryClient } from '@tanstack/react-query'
import { lazy, Suspense } from 'react'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import * as z from 'zod'

import { Button } from '@/components/ui/button'
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import type { ActivityName, WeeklyReport } from '@/features/activities/api'
import { ActivityRules } from '@/features/activities/components/activity-rules'
import {
  defaultWeeklySlogan,
  weeklySlogan,
} from '@/features/activities/weekly-report'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'

import { SettingsForm } from '../components/settings-form-layout'
import { SettingsPageFormActions } from '../components/settings-page-context'
import { SettingsSection } from '../components/settings-section'
import { useUpdateOption } from '../hooks/use-update-option'
import { safeJsonParse } from '../utils/json-parser'

const WeeklyPoster = lazy(() =>
  import('@/features/activities/components/weekly-poster').then(
    ({ WeeklyPoster }) => ({ default: WeeklyPoster })
  )
)

// A settings preview never queries the administrator's usage or invitation.
const exampleReport: WeeklyReport = {
  start_time: Date.UTC(2026, 11, 27, 16) / 1000,
  end_time: Date.UTC(2027, 0, 3, 16) / 1000 - 1,
  calls: 12846,
  tokens: 128_000_000,
  model: 'DeepSeek',
  group: '国模',
  ratio: 0.13,
  official_ratio: 1,
  savings_percent: 87,
}

const maxCharacters = 4000
const savedNotices = z.strictObject({
  wheel: z.string().default(''),
  cashback: z.string().default(''),
  invite: z.string().default(''),
  invite_slogan: z.string().optional().transform(weeklySlogan),
})

export function ActivityNoticesSection(props: { value: string }) {
  const { t } = useTranslation()
  const parsed = savedNotices.safeParse(
    safeJsonParse(props.value, { silent: true })
  )
  if (!parsed.success) {
    return <p role='alert'>{t('Invalid activity notices.')}</p>
  }
  return (
    <SettingsSection title={t('Activity notices')}>
      <ActivityNoticesForm notices={parsed.data} />
    </SettingsSection>
  )
}

function ActivityNoticesForm(props: { notices: z.infer<typeof savedNotices> }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const client = useQueryClient()
  const update = useUpdateOption()
  const fieldSchema = z
    .string()
    .refine((value) => [...value].length <= maxCharacters, {
      message: t('Each activity notice can contain up to 4,000 characters.'),
    })
  const form = useForm({
    resolver: zodResolver(
      z.object({
        wheel: fieldSchema,
        cashback: fieldSchema,
        invite: fieldSchema,
        invite_slogan: z.string().refine(
          (value) => {
            const lines = weeklySlogan(value).split('\n')
            return (
              lines.length <= 2 && lines.every((line) => [...line].length <= 32)
            )
          },
          {
            message: t(
              'The slogan can have up to 2 lines of 32 characters each.'
            ),
          }
        ),
      })
    ),
    mode: 'onChange',
    values: props.notices,
    resetOptions: { keepDirtyValues: true },
  })
  const { isDirty, isValid, errors } = form.formState
  const save = form.handleSubmit((notices) => {
    const slogan = weeklySlogan(notices.invite_slogan)
    update.mutate(
      {
        key: 'console_setting.activity_notices',
        value: JSON.stringify({
          ...notices,
          invite_slogan: slogan === defaultWeeklySlogan ? undefined : slogan,
        }),
      },
      {
        onSuccess: () => {
          // Preserve drafts during background refreshes, but show the exact
          // saved text (including the blank-to-default fallback) after a save.
          form.reset(
            { ...notices, invite_slogan: slogan },
            { keepDirtyValues: false }
          )
          void client.invalidateQueries({ queryKey: ['activity-center'] })
        },
      }
    )
  })
  const choices: { id: ActivityName; title: string }[] = [
    { id: 'wheel', title: t('Prize wheel') },
    { id: 'cashback', title: t('Usage cashback') },
    { id: 'invite', title: t('Invite & earn') },
  ]

  return (
    <Form {...form}>
      <SettingsForm onSubmit={save} noValidate>
        <SettingsPageFormActions
          onSave={save}
          isSaving={update.isPending}
          isSaveDisabled={!isDirty || !isValid}
        />
        <Tabs defaultValue='cashback' className='min-w-0 gap-4'>
          <TabsList
            className='w-full overflow-x-auto'
            aria-label={t('Activity notices')}
          >
            {choices.map(({ id, title }) => (
              <TabsTrigger
                key={id}
                value={id}
                className={
                  errors[id] || (id === 'invite' && errors.invite_slogan)
                    ? 'text-destructive'
                    : undefined
                }
              >
                {title}
              </TabsTrigger>
            ))}
          </TabsList>
          <p className='text-muted-foreground text-sm leading-relaxed'>
            {t(
              'Write in Markdown or HTML. Leave the notice blank to show the default rules. Saving updates all three activities.'
            )}
          </p>
          {choices.map(({ id }) => (
            <TabsContent key={id} value={id} className='min-w-0'>
              <FormField
                control={form.control}
                name={id}
                render={({ field, fieldState }) => (
                  <div className='grid min-w-0 gap-5 lg:grid-cols-2'>
                    <FormItem className='min-w-0 content-start'>
                      <div className='flex flex-wrap items-center justify-between gap-2'>
                        <FormLabel>{t('Announcement content')}</FormLabel>
                        <Button
                          type='button'
                          size='sm'
                          variant='ghost'
                          disabled={!field.value || update.isPending}
                          onClick={() => field.onChange('')}
                        >
                          {t('Restore default rules')}
                        </Button>
                      </div>
                      <FormControl>
                        <Textarea
                          {...field}
                          disabled={update.isPending}
                          rows={10}
                          className='min-h-60'
                          placeholder={t(
                            'Enter announcement content (supports Markdown/HTML)'
                          )}
                        />
                      </FormControl>
                      <div className='flex items-start justify-end gap-2'>
                        <FormMessage className='me-auto' />
                        <span className='text-muted-foreground shrink-0 text-xs tabular-nums'>
                          {formatNumber([...field.value].length, locale)} /{' '}
                          {formatNumber(maxCharacters, locale)}
                        </span>
                      </div>
                    </FormItem>
                    <section
                      aria-label={t('Preview')}
                      className='min-w-0 space-y-2'
                    >
                      <h3 className='flex min-h-8 items-center text-sm font-medium'>
                        {t('Preview')}
                      </h3>
                      <div className='bg-muted/30 min-h-60 rounded-lg border p-4'>
                        {!fieldState.invalid && (
                          <ActivityRules activity={id} notice={field.value} />
                        )}
                      </div>
                    </section>
                  </div>
                )}
              />
              {id === 'invite' && (
                <>
                  <Separator className='my-5' />
                  <FormField
                    control={form.control}
                    name='invite_slogan'
                    render={({ field, fieldState }) => (
                      <div className='grid min-w-0 gap-5 lg:grid-cols-2'>
                        <FormItem className='min-w-0 content-start'>
                          <div className='flex flex-wrap items-center justify-between gap-2'>
                            <FormLabel>{t('Weekly report slogan')}</FormLabel>
                            <Button
                              type='button'
                              size='sm'
                              variant='ghost'
                              disabled={
                                field.value === defaultWeeklySlogan ||
                                update.isPending
                              }
                              onClick={() =>
                                field.onChange(defaultWeeklySlogan)
                              }
                            >
                              {t('Restore default slogan')}
                            </Button>
                          </div>
                          <FormControl>
                            <Textarea
                              {...field}
                              disabled={update.isPending}
                              rows={2}
                              placeholder={defaultWeeklySlogan}
                              className='min-h-24 leading-6'
                            />
                          </FormControl>
                          <FormMessage />
                          <FormDescription>
                            {t(
                              'Use up to 2 lines of plain text, 32 characters each. The second line is highlighted. Leave blank to use the default slogan.'
                            )}
                          </FormDescription>
                          <p className='text-muted-foreground text-xs leading-relaxed'>
                            {t(
                              'Editing the slogan does not change the personal invitation link in the QR code.'
                            )}
                          </p>
                        </FormItem>
                        <section
                          aria-label={t('Report preview (sample data)')}
                          className='min-w-0 space-y-2'
                        >
                          <h3 className='flex min-h-8 items-center text-sm font-medium'>
                            {t('Report preview (sample data)')}
                          </h3>
                          <Suspense
                            fallback={
                              <Skeleton className='aspect-[20/11] w-full rounded-xl' />
                            }
                          >
                            <WeeklyPoster
                              report={exampleReport}
                              slogan={
                                fieldState.invalid ? undefined : field.value
                              }
                            />
                          </Suspense>
                        </section>
                      </div>
                    )}
                  />
                </>
              )}
            </TabsContent>
          ))}
        </Tabs>
      </SettingsForm>
    </Form>
  )
}
