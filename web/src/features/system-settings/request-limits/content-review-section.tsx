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
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { RefreshCw, ShieldCheck } from 'lucide-react'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { z } from 'zod'

import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { PasswordInput } from '@/components/password-input'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Combobox } from '@/components/ui/combobox'
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'

import {
  SettingsControlGroup,
  SettingsForm,
  SettingsFormGrid,
  SettingsSwitchField,
} from '../components/settings-form-layout'
import { SettingsPageFormActions } from '../components/settings-page-context'
import { SettingsSection } from '../components/settings-section'
import {
  getReviewModels,
  getReviewSettings,
  updateReviewSettings,
  type ReviewSettings,
} from './content-review-api'
import { ReviewModelPicker } from './review-model-picker'
import { ReviewStoragePanel } from './review-storage'
import { ReviewUserSelect } from './review-user-select'

const settingsQuery = ['content-review-settings'] as const

export function ContentReviewSection() {
  const { t } = useTranslation()
  const settings = useQuery({
    queryKey: settingsQuery,
    queryFn: getReviewSettings,
    refetchOnWindowFocus: false,
    gcTime: 0,
  })
  if (settings.isPending) return <LoadingState />
  if (!settings.data) {
    return <ErrorState onRetry={() => void settings.refetch()} />
  }
  return (
    <SettingsSection title={t('Content review')}>
      {settings.data.storage_unavailable && (
        <Alert variant='destructive'>
          <AlertDescription>
            {t(
              'Request storage is unavailable. Check the shared directory and its original .archive-key file.'
            )}
          </AlertDescription>
        </Alert>
      )}
      {!settings.data.storage_unavailable && <ReviewStoragePanel />}
      <ReviewSettingsForm saved={settings.data} />
    </SettingsSection>
  )
}

function ReviewSettingsForm({ saved }: { saved: ReviewSettings }) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const range = t('Count must be between {{min}} and {{max}}', {
    min: 1,
    max: 365,
  })
  const schema = z
    .object({
      enabled: z.boolean(),
      scope: z.enum(['user', 'all']),
      model_scope: z.enum(['all', 'selected']),
      selected_models: z.array(z.string()),
      user_id: z.number().int().nonnegative(),
      retention_days: z
        .number({ error: range })
        .int(range)
        .min(1, range)
        .max(365, range),
      ai_enabled: z.boolean(),
      base_url: z.string().trim().max(2048),
      api_key: z.string().max(4096),
      clear_key: z.boolean(),
      model: z.string().trim().max(512),
      instructions: z.string().max(16000),
    })
    .superRefine((v, ctx) => {
      if (!v.enabled) return
      if (v.scope === 'user' && !v.user_id) {
        ctx.addIssue({
          code: 'custom',
          path: ['user_id'],
          message: t('Select a user to review.'),
        })
      }
      if (v.model_scope === 'selected' && !v.selected_models.length) {
        ctx.addIssue({
          code: 'custom',
          path: ['selected_models'],
          message: t('Select at least one model.'),
        })
      }
      if (!v.ai_enabled) return
      for (const field of ['base_url', 'model'] as const) {
        if (!v[field]) {
          ctx.addIssue({
            code: 'custom',
            path: [field],
            message: t('Enter the review API URL and model.'),
          })
        }
      }
    })
  const defaults = { ...saved, api_key: '', clear_key: false }
  const form = useForm({
    resolver: zodResolver(schema),
    defaultValues: defaults,
  })
  const [enabled, scope, ai, baseURL, clearKey, modelScope] = form.watch([
    'enabled',
    'scope',
    'ai_enabled',
    'base_url',
    'clear_key',
    'model_scope',
  ])
  const savedKey = saved.has_api_key && baseURL.trim() === saved.base_url
  const save = useMutation({
    // Keep the credential out of mutation variables and query keys.
    mutationFn: () => {
      const values = schema.parse(form.getValues())
      if (!values.enabled) {
        values.model_scope = saved.model_scope
        values.selected_models = saved.selected_models
      }
      if (values.model_scope === 'all') {
        values.selected_models = []
      }
      return updateReviewSettings(values)
    },
    gcTime: 0,
    onSuccess: (response) => {
      client.setQueryData(settingsQuery, response)
      form.reset({ ...response, api_key: '', clear_key: false })
      toast.success(t('Saved successfully'))
    },
  })
  const models = useMutation({
    mutationFn: () =>
      getReviewModels({
        base_url: form.getValues('base_url'),
        api_key: form.getValues('api_key'),
        clear_key: form.getValues('clear_key'),
      }),
    gcTime: 0,
    onSuccess: (list) => {
      if (!list.length) toast.info(t('No models found'))
    },
  })
  const submit = form.handleSubmit(() => {
    if (!save.isPending && form.formState.isDirty) save.mutate()
  })
  const set = (name: 'enabled' | 'ai_enabled' | 'clear_key', value: boolean) =>
    form.setValue(name, value, { shouldDirty: true })
  return (
    <Form {...form}>
      <SettingsForm onSubmit={submit}>
        <SettingsPageFormActions
          onSave={submit}
          isSaving={save.isPending}
          isSaveDisabled={!form.formState.isDirty}
        />
        <SettingsControlGroup className='review-panel'>
          <SettingsSwitchField
            controlId='keep-requests'
            checked={enabled}
            onCheckedChange={(v) => set('enabled', v)}
            label={t('Retain API requests')}
            description={t(
              'Keep requests, attachments and model responses together. Only root administrators can view or download them in Usage Logs.'
            )}
          />
          {enabled && (
            <SettingsFormGrid className='border-t pt-4 pb-2'>
              <FormField
                control={form.control}
                name='scope'
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('Retention scope')}</FormLabel>
                    <FormControl>
                      <RadioGroup
                        className='flex flex-wrap gap-x-6 gap-y-2 py-1.5'
                        value={field.value}
                        onValueChange={field.onChange}
                      >
                        <Label>
                          <RadioGroupItem value='all' />
                          {t('All users')}
                        </Label>
                        <Label>
                          <RadioGroupItem value='user' />
                          {t('One user')}
                        </Label>
                      </RadioGroup>
                    </FormControl>
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name='retention_days'
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('Retention period (days)')}</FormLabel>
                    <FormControl>
                      <Input
                        {...field}
                        type='number'
                        min={1}
                        max={365}
                        step={1}
                        value={Number.isFinite(field.value) ? field.value : ''}
                        onChange={(e) =>
                          field.onChange(e.currentTarget.valueAsNumber)
                        }
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              {scope === 'user' && (
                <FormField
                  control={form.control}
                  name='user_id'
                  render={({ field }) => (
                    <FormItem>
                      <Label htmlFor='review-account'>{t('User')}</Label>
                      <ReviewUserSelect
                        value={field.value}
                        onChange={field.onChange}
                      />
                      <FormMessage />
                    </FormItem>
                  )}
                />
              )}
              <FormField
                control={form.control}
                name='model_scope'
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('Model scope')}</FormLabel>
                    <FormControl>
                      <RadioGroup
                        className='flex flex-wrap gap-x-6 gap-y-2 py-1.5'
                        value={field.value}
                        onValueChange={field.onChange}
                      >
                        <Label>
                          <RadioGroupItem value='all' />
                          {t('All models')}
                        </Label>
                        <Label>
                          <RadioGroupItem value='selected' />
                          {t('Specific models')}
                        </Label>
                      </RadioGroup>
                    </FormControl>
                  </FormItem>
                )}
              />
              {modelScope === 'selected' && (
                <FormField
                  control={form.control}
                  name='selected_models'
                  render={({ field, fieldState }) => (
                    <FormItem className='lg:col-span-2'>
                      <ReviewModelPicker
                        value={field.value}
                        onChange={field.onChange}
                        invalid={fieldState.invalid}
                      />
                      <FormMessage />
                    </FormItem>
                  )}
                />
              )}
            </SettingsFormGrid>
          )}
          <p className='text-muted-foreground pb-1 text-xs leading-5'>
            {t(
              'Repeated history is shared only within the same account. Each request keeps its own response up to 128 MiB. Expired records are removed automatically.'
            )}
          </p>
        </SettingsControlGroup>
        {enabled && (
          <SettingsControlGroup className='review-panel'>
            <SettingsSwitchField
              controlId='auto-review'
              checked={ai}
              onCheckedChange={(v) => set('ai_enabled', v)}
              label={t('Automatic AI review after requests')}
              description={t(
                'Only user text and images go to the review model. Responses are excluded. Violations are flagged with reasons, without automatic bans.'
              )}
            />
            {ai && (
              <SettingsFormGrid className='border-t pt-4 pb-2'>
                <FormField
                  control={form.control}
                  name='base_url'
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t('Review API URL')}</FormLabel>
                      <FormControl>
                        <Input
                          {...field}
                          placeholder='https://api.example.com/v1'
                          type='url'
                          autoComplete='off'
                          onChange={(e) => {
                            field.onChange(e)
                            if (form.getValues('api_key')) {
                              form.setValue('api_key', '', {
                                shouldDirty: true,
                              })
                            }
                            set('clear_key', false)
                            models.reset()
                          }}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name='api_key'
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t('API Key')}</FormLabel>
                      <FormControl>
                        <PasswordInput
                          {...field}
                          autoComplete='new-password'
                          disabled={clearKey && savedKey}
                          placeholder={
                            savedKey
                              ? t('Leave blank to keep the saved key')
                              : t('Optional')
                          }
                        />
                      </FormControl>
                      {savedKey && (
                        <Label className='text-xs'>
                          <Checkbox
                            checked={clearKey}
                            onCheckedChange={(v) => {
                              set('clear_key', v === true)
                              field.onChange('')
                            }}
                          />
                          {t('Remove saved key')}
                        </Label>
                      )}
                      {saved.has_api_key && !savedKey && (
                        <p className='text-xs text-amber-700 dark:text-amber-400'>
                          {t(
                            'The saved key will not be used at a different URL.'
                          )}
                        </p>
                      )}
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name='model'
                  render={({ field }) => (
                    <FormItem className='lg:col-span-2'>
                      <FormLabel>{t('Review model')}</FormLabel>
                      <div className='flex min-w-0 flex-wrap gap-2'>
                        <div className='min-w-0 flex-[1_1_14rem]'>
                          <FormControl>
                            <Combobox
                              allowCustomValue
                              options={(models.data ?? []).map((value) => ({
                                label: value,
                                value,
                              }))}
                              value={field.value}
                              onValueChange={(v) => field.onChange(v ?? '')}
                              placeholder={t('Enter or select a vision model')}
                              aria-label={t('Review model')}
                            />
                          </FormControl>
                        </div>
                        <Button
                          variant='outline'
                          type='button'
                          disabled={!baseURL.trim() || models.isPending}
                          onClick={() => models.mutate()}
                        >
                          <RefreshCw
                            className={cn(
                              'size-4',
                              models.isPending && 'animate-spin'
                            )}
                          />
                          {t('Fetch models')}
                        </Button>
                      </div>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name='instructions'
                  render={({ field }) => (
                    <FormItem className='lg:col-span-2'>
                      <FormLabel>{t('Review rules')}</FormLabel>
                      <FormControl>
                        <Textarea
                          {...field}
                          rows={4}
                          className='resize-y'
                          placeholder={t(
                            'Optional. Describe what to flag. By default the model checks for serious wrongdoing, exploitation and violence.'
                          )}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <p className='text-muted-foreground flex gap-2 text-xs leading-5 lg:col-span-2'>
                  <ShieldCheck className='mt-0.5 size-4 shrink-0' />
                  {t(
                    'Use a trusted OpenAI-compatible endpoint. Each review may incur a charge.'
                  )}
                </p>
              </SettingsFormGrid>
            )}
          </SettingsControlGroup>
        )}
      </SettingsForm>
    </Form>
  )
}
