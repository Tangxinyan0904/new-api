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
import { ArrowRight, ChartNoAxesCombined, Info } from 'lucide-react'
import { useId, useState } from 'react'
import { useForm, useFormContext, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { Button } from '@/components/ui/button'
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from '@/components/ui/input-group'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber, formatPercent } from '@/lib/format'

import {
  cacheFormSchema,
  cacheFormValues,
  cachePassSample,
  useSaveMonitor,
  type CacheFormValues,
} from '../lib/monitor-form'
import type { ChannelStatusItem } from '../types'
import { MonitorBrand } from './monitor-brand'

export function CacheSettingsFields(props: {
  disabled?: boolean
  allowEmpty?: boolean
}) {
  const { t } = useTranslation()
  const { control } = useFormContext<CacheFormValues>()
  const fields = [
    {
      name: 'cache_hit_threshold',
      label: props.allowEmpty
        ? t('Cache hit threshold')
        : t('Per-request threshold'),
      unit: '%',
    },
    {
      name: 'cache_compensation',
      label: t('Cache compensation'),
      unit: t('percentage points'),
    },
    { name: 'cache_display_cap', label: t('Display cap'), unit: '%' },
  ] as const
  return (
    <div className='grid grid-cols-2 items-start gap-2.5 sm:grid-cols-[1fr_1.18fr_1fr] sm:gap-3'>
      {fields.map(({ name, label, unit }) => (
        <FormField
          key={name}
          control={control}
          name={name}
          render={({ field }) => (
            <FormItem className='min-w-0 first:col-span-2 sm:first:col-span-1'>
              <FormLabel className='text-[13px] leading-snug font-semibold'>
                {label}
              </FormLabel>
              <InputGroup className='h-9.5 rounded-xl border-slate-200 dark:border-slate-700'>
                <FormControl>
                  <InputGroupInput
                    {...field}
                    className='pl-3 font-semibold tabular-nums md:text-[15px]'
                    inputMode={
                      name === 'cache_hit_threshold' ? 'numeric' : 'decimal'
                    }
                    disabled={props.disabled}
                    placeholder={
                      name === 'cache_hit_threshold' && props.allowEmpty
                        ? t('Off')
                        : undefined
                    }
                  />
                </FormControl>
                <InputGroupAddon align='inline-end' className='max-w-[55%]'>
                  <InputGroupText className='text-xs leading-tight [overflow-wrap:anywhere]'>
                    {unit}
                  </InputGroupText>
                </InputGroupAddon>
              </InputGroup>
              {!props.disabled && <FormMessage className='text-xs' />}
            </FormItem>
          )}
        />
      ))}
    </div>
  )
}

function GroupCachePreview(props: {
  monitor: ChannelStatusItem
  values: CacheFormValues
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const threshold = Number(props.values.cache_hit_threshold)
  const compensation = Number(props.values.cache_compensation)
  const cap = Number(props.values.cache_display_cap)
  const sample = cachePassSample(props.monitor, threshold)
  const raw = sample?.raw ?? null
  const displayed = raw === null ? null : Math.min(cap, raw + compensation)
  let summary = t('Save to calculate the rate for this threshold.')
  if (sample && raw === null) summary = t('No eligible requests to display.')
  if (sample && raw !== null) {
    summary = t('{{hits}} of {{total}} eligible requests met the threshold.', {
      hits: formatNumber(sample.hits, locale),
      total: formatNumber(sample.total, locale),
    })
    if (raw + compensation > cap) {
      summary = `${summary} ${t('Capped at {{cap}}.', { cap: formatPercent(cap) })}`
    }
  }

  return (
    <div className='text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-300'>
      <p>
        {t(
          'Successful requests with input qualify when their cache hit rate reaches {{threshold}}%.',
          { threshold: formatNumber(threshold, locale) }
        )}
      </p>
      <section
        aria-live='polite'
        className='mt-4 mb-3.5 rounded-2xl border border-blue-100 bg-linear-to-br from-sky-50/40 to-blue-50 p-3 sm:px-4 sm:py-3.5 dark:border-blue-900 dark:from-sky-900/25 dark:to-blue-950/40'
      >
        <div className='flex flex-wrap items-center gap-1.5 font-semibold text-sky-700 dark:text-sky-300'>
          <ChartNoAxesCombined aria-hidden='true' className='size-4' />
          <span className='text-sm'>{t('Group preview')}</span>
          <span className='ms-auto text-xs font-normal text-slate-500 dark:text-slate-300'>
            {t('Last hour')}
          </span>
        </div>
        <div className='flex items-center justify-between gap-1 py-4 [overflow-wrap:anywhere] tabular-nums sm:gap-2 [&_strong]:block [&_strong]:text-lg [&_strong]:leading-snug [&_strong]:tracking-tight sm:[&_strong]:text-[23px]'>
          <div>
            {t('Logged pass rate')}
            <strong className='text-slate-800 dark:text-slate-100'>
              {raw === null ? '—' : formatPercent(raw)}
            </strong>
          </div>
          <span className='text-xl text-slate-400' aria-hidden='true'>
            +
          </span>
          <div className='min-w-0'>
            {t('Compensation')}
            <strong className='text-slate-800 dark:text-slate-100'>
              {formatNumber(compensation, locale)}{' '}
              <small className='text-[10px] tracking-normal sm:text-xs'>
                {t('percentage points')}
              </small>
            </strong>
          </div>
          <ArrowRight
            aria-hidden='true'
            className='size-4 shrink-0 text-slate-400 sm:size-5'
          />
          <div>
            {t('Displayed rate')}
            <strong className='text-[#147acb] dark:text-sky-300'>
              {displayed === null ? '—' : formatPercent(displayed)}
            </strong>
          </div>
        </div>
        <div className='border-t border-dashed border-blue-200 pt-2.5 dark:border-sky-800'>
          {summary}
        </div>
      </section>
      <div className='flex items-start gap-1.5'>
        <Info
          aria-hidden='true'
          className='mt-0.5 size-4 shrink-0 text-sky-600 dark:text-sky-300'
        />
        {t('Display only. Logs and billing stay unchanged.')}
      </div>
    </div>
  )
}

export function CacheSettingsDialog(props: {
  monitor: ChannelStatusItem | null
  onOpenChange: (open: boolean) => void
}) {
  if (!props.monitor) return null
  return (
    <CacheEditor
      key={props.monitor.id}
      monitor={props.monitor}
      onOpenChange={props.onOpenChange}
    />
  )
}

function CacheEditor(props: {
  monitor: ChannelStatusItem
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useTranslation()
  const monitor = props.monitor
  const formId = useId()
  const switchId = useId()
  const [enabled, setEnabled] = useState(monitor.cache_hit_threshold > 0)
  const form = useForm<CacheFormValues>({
    resolver: zodResolver(cacheFormSchema),
    mode: 'onChange',
    defaultValues: {
      ...cacheFormValues(monitor),
      cache_hit_threshold: String(monitor.cache_hit_threshold || 80),
    },
  })
  const preview = cacheFormSchema.safeParse(useWatch({ control: form.control }))
  const mutation = useSaveMonitor(monitor.id, props.onOpenChange)
  function save(values: CacheFormValues) {
    if (!monitor.group || mutation.isPending) return
    mutation.mutate({
      group: monitor.group,
      public_name: monitor.public_name,
      public_enabled: monitor.public_enabled,
      name_color: monitor.name_color,
      ...values,
    })
  }
  return (
    <Dialog
      open
      onOpenChange={props.onOpenChange}
      initialFocus={false}
      title={
        <span className='flex min-w-0 items-center gap-2.5 pe-8'>
          <MonitorBrand name={monitor.public_name} />
          <span className='min-w-0 truncate' title={monitor.public_name}>
            {monitor.public_name}
          </span>
          <span className='max-w-[65%] shrink-0 leading-snug [overflow-wrap:anywhere]'>
            · {t('Cache settings')}
          </span>
        </span>
      }
      description={t('This group and all its models share these settings.')}
      contentClassName='max-w-[calc(100%-1.5rem)] rounded-3xl border-2 border-[#ffcbd9] text-[#25394f] shadow-[2px_3px_0_#ffcbd9,0_22px_60px_#0d22391c] ring-0 sm:max-w-[548px] sm:p-6 dark:border-pink-900 dark:text-slate-100 dark:shadow-xl [&_[data-slot=dialog-close]]:top-3 [&_[data-slot=dialog-close]]:right-3 [&_[data-slot=dialog-close]]:bg-muted sm:[&_[data-slot=dialog-close]]:top-5 sm:[&_[data-slot=dialog-close]]:right-5'
      headerClassName='border-b border-dashed border-[#fbd7e1] pb-4 dark:border-pink-900'
      titleClassName='font-bold tracking-tight sm:text-lg'
      descriptionClassName='text-[13px] text-slate-600 dark:text-slate-300'
      footerClassName='mx-0 mb-0 flex-row justify-end gap-2.5 border-0 bg-transparent p-0 sm:mx-0 sm:mb-0 sm:p-0'
      footer={
        <>
          <Button
            type='button'
            variant='outline'
            className='h-9 px-5'
            onClick={() => props.onOpenChange(false)}
          >
            {t('Cancel')}
          </Button>
          <Button
            type='submit'
            className='h-9 px-5'
            form={formId}
            disabled={
              !monitor.group ||
              mutation.isPending ||
              (enabled && !preview.success)
            }
          >
            {t('Save')}
          </Button>
        </>
      }
    >
      <Form {...form}>
        <form
          id={formId}
          className='space-y-3'
          onSubmit={
            enabled
              ? form.handleSubmit(save)
              : (event) => {
                  event.preventDefault()
                  save({ ...cacheFormValues(monitor), cache_hit_threshold: '' })
                }
          }
        >
          <div className='mb-4 flex items-center justify-between gap-2'>
            <Label htmlFor={switchId} className='text-[15px] font-bold'>
              {t('Show cache pass rate')}
            </Label>
            <Switch
              id={switchId}
              checked={enabled}
              onCheckedChange={setEnabled}
            />
          </div>
          <CacheSettingsFields disabled={!enabled} />
          {!enabled && (
            <p className='text-muted-foreground text-xs'>
              {t('Hide cache statistics on the card and in model details.')}
            </p>
          )}
          {enabled && preview.success && (
            <GroupCachePreview monitor={monitor} values={preview.data} />
          )}
        </form>
      </Form>
    </Dialog>
  )
}
