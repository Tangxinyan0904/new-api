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
import { useQuery } from '@tanstack/react-query'
import { ArrowRight, ChartNoAxesCombined, Info } from 'lucide-react'
import { useId } from 'react'
import { useForm, useFormContext, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion'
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
import { Switch } from '@/components/ui/switch'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber, formatPercent } from '@/lib/format'

import { channelStatusQueryKeys, getChannelStatusDetail } from '../api'
import {
  metricFormSchema,
  metricFormValues,
  useSaveMonitor,
  type MetricFormValues,
} from '../lib/monitor-form'
import { rateColorStyle, rateTextClass } from '../lib/rate-color'
import {
  formatCacheTokenSummary,
  formatFirstTokenTime,
} from '../lib/status-format'
import type { ChannelStatusItem } from '../types'
import { FirstTokenFields } from './first-token-fields'
import { MonitorBrand } from './monitor-brand'

export function CacheSettingsFields() {
  const { t } = useTranslation()
  const { control, resetField } = useFormContext<MetricFormValues>()
  const enabled = useWatch({ control, name: 'cache_enabled' })
  const fields = [
    {
      name: 'cache_compensation',
      label: t('Cache compensation'),
      unit: t('percentage points'),
    },
    { name: 'cache_display_cap', label: t('Display cap'), unit: '%' },
  ] as const
  return (
    <div className='space-y-3'>
      <FormField
        control={control}
        name='cache_enabled'
        render={({ field }) => (
          <FormItem className='flex items-center justify-between gap-2'>
            <FormLabel className='text-[15px] font-bold'>
              {t('Show cache hit rate')}
            </FormLabel>
            <FormControl>
              <Switch
                checked={field.value}
                onCheckedChange={(next) => {
                  if (!next) {
                    // Disabled inputs must keep the saved values even if the draft was invalid.
                    resetField('cache_compensation')
                    resetField('cache_display_cap')
                  }
                  field.onChange(next)
                }}
              />
            </FormControl>
          </FormItem>
        )}
      />
      <div className='grid grid-cols-[1.18fr_1fr] items-start gap-2.5 sm:gap-3'>
        {fields.map(({ name, label, unit }) => (
          <FormField
            key={name}
            control={control}
            name={name}
            render={({ field }) => (
              <FormItem className='min-w-0'>
                <FormLabel className='text-[13px] leading-snug font-semibold'>
                  {label}
                </FormLabel>
                <InputGroup className='h-9.5 rounded-xl border-slate-200 dark:border-slate-700'>
                  <FormControl>
                    <InputGroupInput
                      {...field}
                      className='pl-3 font-semibold tabular-nums md:text-[15px]'
                      inputMode='decimal'
                      disabled={!enabled}
                    />
                  </FormControl>
                  <InputGroupAddon align='inline-end' className='max-w-[55%]'>
                    <InputGroupText className='text-xs leading-tight [overflow-wrap:anywhere]'>
                      {unit}
                    </InputGroupText>
                  </InputGroupAddon>
                </InputGroup>
                {enabled && <FormMessage className='text-xs' />}
              </FormItem>
            )}
          />
        ))}
      </div>
      <p className='text-muted-foreground text-xs leading-relaxed'>
        {enabled
          ? t(
              'Cache hit rate is cached input tokens divided by total input tokens.'
            )
          : t('Hide cache statistics on the card and in model details.')}
      </p>
    </div>
  )
}

function GroupCachePreview(props: {
  monitor: ChannelStatusItem
  values: MetricFormValues
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const compensation = Number(props.values.cache_compensation)
  const cap = Number(props.values.cache_display_cap)
  const raw =
    props.monitor.cache_input_tokens > 0 ? props.monitor.cache_hit_rate : null
  const displayed = raw === null ? null : Math.min(cap, raw + compensation)
  let summary = formatCacheTokenSummary(t, props.monitor, locale)
  if (raw !== null && raw + compensation > cap) {
    summary = `${summary} ${t('Capped at {{cap}}.', { cap: formatPercent(cap) })}`
  }

  return (
    <div className='text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-300'>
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
            {t('Logged cache hit rate')}
            <strong className={rateTextClass} style={rateColorStyle(raw)}>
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
            <strong className={rateTextClass} style={rateColorStyle(displayed)}>
              {displayed === null ? '—' : formatPercent(displayed)}
            </strong>
          </div>
        </div>
        <div className='border-t border-dashed border-blue-200 pt-2.5 [overflow-wrap:anywhere] dark:border-sky-800'>
          {summary}
        </div>
      </section>
    </div>
  )
}

function ModelMeasurements(props: { monitorId: number }) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const query = useQuery({
    queryKey: channelStatusQueryKeys.detail(props.monitorId),
    queryFn: () => getChannelStatusDetail(props.monitorId),
    meta: { errorToast: false, redirectOnServerError: false },
  })

  if (query.isPending) {
    return <LoadingState inline size='sm' message={t('Loading...')} />
  }
  if (!query.data) {
    return (
      <ErrorState
        className='min-h-0 py-3'
        title={t('Channel details unavailable')}
        onRetry={() => void query.refetch()}
      />
    )
  }
  if (query.data.models.length === 0) {
    return (
      <EmptyState
        className='min-h-0 py-3'
        title={t('No calls in the last hour')}
      />
    )
  }

  const showCache = query.data.monitor.cache_enabled
  return (
    <ul className='divide-y text-xs tabular-nums'>
      {query.data.models.map((model) => (
        <li
          key={model.model}
          className='space-y-1 py-2 [overflow-wrap:anywhere]'
        >
          <div className='font-semibold'>{model.model}</div>
          <div className='flex flex-wrap gap-x-4 gap-y-1'>
            <span>
              {t('Measured first token')}{' '}
              <strong>
                {formatFirstTokenTime(model.average_first_token_ms)}
              </strong>
            </span>
            {showCache && (
              <span>
                {t('Logged cache hit rate')}{' '}
                <strong>
                  {model.cache_hit_rate === null
                    ? '—'
                    : formatPercent(model.cache_hit_rate)}
                </strong>
              </span>
            )}
          </div>
          {showCache && model.cache_hit_rate !== null && (
            <div className='text-muted-foreground'>
              {formatCacheTokenSummary(t, model, locale)}
            </div>
          )}
        </li>
      ))}
    </ul>
  )
}

export function MetricSettingsDialog(props: {
  monitor: ChannelStatusItem | null
  onOpenChange: (open: boolean) => void
}) {
  if (!props.monitor) return null
  return (
    <MetricEditor
      key={props.monitor.id}
      monitor={props.monitor}
      onOpenChange={props.onOpenChange}
    />
  )
}

function MetricEditor(props: {
  monitor: ChannelStatusItem
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useTranslation()
  const monitor = props.monitor
  const formId = useId()
  const form = useForm<MetricFormValues>({
    resolver: zodResolver(metricFormSchema),
    mode: 'onChange',
    defaultValues: metricFormValues(monitor),
  })
  const preview = metricFormSchema.safeParse(
    useWatch({ control: form.control })
  )
  const mutation = useSaveMonitor(monitor.id, props.onOpenChange)
  function save(values: MetricFormValues) {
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
            · {t('Metric settings')}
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
            disabled={!monitor.group || mutation.isPending || !preview.success}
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
          onSubmit={form.handleSubmit(save)}
        >
          <CacheSettingsFields />
          {preview.success && preview.data.cache_enabled && (
            <GroupCachePreview monitor={monitor} values={preview.data} />
          )}
          <FirstTokenFields monitor={monitor} />
          <div className='text-muted-foreground flex items-start gap-1.5 text-xs'>
            <Info aria-hidden className='mt-0.5 size-3.5 shrink-0' />
            {t('Display only. Logs and billing stay unchanged.')}
          </div>
        </form>
      </Form>
      <Accordion className='mt-3 border-t'>
        <AccordionItem value='measurements'>
          <AccordionTrigger type='button'>
            {t('Model breakdown')}
          </AccordionTrigger>
          <AccordionContent>
            <ModelMeasurements monitorId={monitor.id} />
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    </Dialog>
  )
}
