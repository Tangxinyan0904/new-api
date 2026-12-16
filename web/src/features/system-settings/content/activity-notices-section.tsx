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
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import * as z from 'zod'

import { Button } from '@/components/ui/button'
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import type { ActivityName } from '@/features/activities/api'
import { ActivityRules } from '@/features/activities/components/activity-rules'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'

import { SettingsForm } from '../components/settings-form-layout'
import { SettingsPageFormActions } from '../components/settings-page-context'
import { SettingsSection } from '../components/settings-section'
import { useUpdateOption } from '../hooks/use-update-option'
import { safeJsonParse } from '../utils/json-parser'

const maxCharacters = 4000
const savedNotices = z.strictObject({
  wheel: z.string().default(''),
  cashback: z.string().default(''),
  invite: z.string().default(''),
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
      })
    ),
    mode: 'onChange',
    values: props.notices,
    resetOptions: { keepDirtyValues: true },
  })
  const { isDirty, isValid, errors } = form.formState
  const save = form.handleSubmit((notices) => {
    update.mutate(
      {
        key: 'console_setting.activity_notices',
        value: JSON.stringify(notices),
      },
      {
        onSuccess: () => {
          form.reset(notices)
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
                className={errors[id] ? 'text-destructive' : undefined}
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
            </TabsContent>
          ))}
        </Tabs>
      </SettingsForm>
    </Form>
  )
}
