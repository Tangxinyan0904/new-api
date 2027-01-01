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
import { useId, useMemo } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { MultiSelect } from '@/components/multi-select'
import { PasswordInput } from '@/components/password-input'
import { Button } from '@/components/ui/button'
import {
  Form,
  FormField,
  FormItem,
  FormLabel,
  FormControl,
  FormMessage,
  FormDescription,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'

import {
  billingAccountSchema,
  normalizePanelURL,
} from '../lib/billing-account-form'
import type { SharedBillingAccount, BillingAccountInput } from '../types'

export function BillingAccountEditor(props: {
  account: SharedBillingAccount | null
  accounts: SharedBillingAccount[]
  channels: { id: number; name: string }[]
  onSave: (input: BillingAccountInput) => Promise<boolean>
  onBack: () => void
}) {
  const { t } = useTranslation()
  const id = useId(),
    account = props.account
  const schema = useMemo(() => billingAccountSchema(account), [account])
  const form = useForm({
    resolver: zodResolver(schema),
    defaultValues: {
      name: account?.name ?? '',
      kind: account?.kind ?? 'newapi',
      panel_url: account?.panel_url ?? '',
      usd_rate: account?.usd_rate ?? 1,
      username: '',
      password: '',
      channel_ids: account?.channel_ids ?? [],
    },
  })
  const kind = useWatch({ control: form.control, name: 'kind' })
  const url = useWatch({ control: form.control, name: 'panel_url' })
  const reuse =
    account &&
    kind === account.kind &&
    normalizePanelURL(url) === normalizePanelURL(account.panel_url)
  const saving = form.formState.isSubmitting
  const choices = useMemo(() => {
    const linkedNames = new Map<number, string[]>()
    for (const other of props.accounts) {
      if (other.id === account?.id) continue
      for (const id of other.channel_ids) {
        const existing = linkedNames.get(id) ?? []
        existing.push(other.name)
        linkedNames.set(id, existing)
      }
    }
    const labels = new Map(
      props.channels.map((ch) => [ch.id, `#${ch.id} · ${ch.name}`])
    )
    for (const channelId of account?.channel_ids ?? []) {
      if (!labels.has(channelId)) labels.set(channelId, `#${channelId}`)
    }
    return {
      labels,
      ids: new Map([...labels].map(([channelId, label]) => [label, channelId])),
      options: [...labels].map(([id, label]) => ({
        value: label,
        label,
        hint: linkedNames.get(id)?.join(', '),
      })),
    }
  }, [props.accounts, props.channels, account])
  return (
    <Dialog
      contentClassName='cost-scope cost-editor'
      open
      onOpenChange={(open) => {
        if (!open && !saving) props.onBack()
      }}
      title={account ? t('Edit billing account') : t('Add billing account')}
      description={t(
        'Login credentials are sent only to this billing panel. Channels can use different API addresses.'
      )}
      footer={
        <>
          <Button
            type='button'
            variant='outline'
            disabled={saving}
            onClick={props.onBack}
          >
            {t('Cancel')}
          </Button>
          <Button type='submit' form={id} disabled={saving}>
            {saving ? t('Checking the upstream…') : t('Save')}
          </Button>
        </>
      }
    >
      <Form {...form}>
        <form
          id={id}
          noValidate
          autoComplete='off'
          onSubmit={form.handleSubmit(async (v) => {
            if (
              await props.onSave({
                ...v,
                panel_url: normalizePanelURL(v.panel_url),
                version: account?.version,
              })
            ) {
              props.onBack()
            }
          })}
          className='grid gap-4'
        >
          <div className='grid gap-4 sm:grid-cols-2'>
            <FormField
              control={form.control}
              name='name'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Name')}</FormLabel>
                  <FormControl>
                    <Input {...field} maxLength={128} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name='kind'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Upstream type')}</FormLabel>
                  <FormControl>
                    <NativeSelect
                      {...field}
                      className='w-full'
                      onChange={(e) => {
                        field.onChange(e)
                        form.resetField('username')
                        form.resetField('password')
                      }}
                    >
                      <NativeSelectOption value='newapi'>
                        New API
                      </NativeSelectOption>
                      <NativeSelectOption value='sub2api'>
                        Sub2API
                      </NativeSelectOption>
                    </NativeSelect>
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>
          <FormField
            control={form.control}
            name='panel_url'
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t('Billing panel URL')}</FormLabel>
                <FormControl>
                  <Input
                    type='url'
                    inputMode='url'
                    placeholder='https://panel.example.com'
                    autoCapitalize='none'
                    spellCheck={false}
                    {...field}
                    onChange={(e) => {
                      field.onChange(e)
                      form.resetField('username')
                      form.resetField('password')
                    }}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <div className='grid gap-4 sm:grid-cols-2'>
            <FormField
              control={form.control}
              name='username'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>
                    {kind === 'sub2api' ? t('Email address') : t('Username')}
                  </FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      type={kind === 'sub2api' ? 'email' : 'text'}
                      autoComplete='off'
                      autoCapitalize='none'
                      spellCheck={false}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name='password'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Password')}</FormLabel>
                  <FormControl>
                    <PasswordInput {...field} autoComplete='new-password' />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>
          {reuse && (
            <p className='text-muted-foreground text-sm'>
              {t(
                'Leave both login fields blank to keep the saved credentials.'
              )}
            </p>
          )}
          <FormField
            control={form.control}
            name='usd_rate'
            render={({ field }) => (
              <FormItem>
                <FormLabel>
                  {t("1 upstream dollar = how many of this site's dollars")}
                </FormLabel>
                <FormControl>
                  <Input
                    {...field}
                    type='number'
                    inputMode='decimal'
                    step='any'
                    min='0'
                    max='100'
                    value={Number.isFinite(field.value) ? field.value : ''}
                    onChange={(e) => field.onChange(e.target.valueAsNumber)}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name='channel_ids'
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t('Channels')}</FormLabel>
                <FormControl>
                  <MultiSelect
                    placeholder={t('Channels')}
                    maxVisibleChips={6}
                    selected={field.value.map(
                      (i) => choices.labels.get(i) ?? `#${i}`
                    )}
                    options={choices.options}
                    onChange={(items) =>
                      field.onChange(
                        items.flatMap((label) => choices.ids.get(label) ?? [])
                      )
                    }
                  />
                </FormControl>
                <FormDescription>
                  {t(
                    'Search by channel name or ID. If a channel uses keys from several accounts, link it to each account. Balances stay separate.'
                  )}
                </FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />
        </form>
      </Form>
    </Dialog>
  )
}
