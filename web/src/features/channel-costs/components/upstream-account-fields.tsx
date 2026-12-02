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
import { useFormContext, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'

import { PasswordInput } from '@/components/password-input'
import {
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

import type { UpstreamBillingFormValues } from '../lib/upstream-billing-form'
import type { UpstreamBillingKind } from '../types'

export function UpstreamAccountFields(props: { kind: UpstreamBillingKind }) {
  const { t } = useTranslation()
  const form = useFormContext<UpstreamBillingFormValues>()
  const authMethod = useWatch({ control: form.control, name: 'auth_method' })
  const authItems = [
    {
      value: 'token',
      label:
        props.kind === 'newapi' ? t('System access token') : t('Channel key'),
    },
    { value: 'password', label: t('Account and password') },
  ]
  return (
    <>
      <FormField
        control={form.control}
        name='auth_method'
        render={({ field }) => (
          <FormItem>
            <FormLabel>{t('Authentication')}</FormLabel>
            <Select
              items={authItems}
              value={field.value}
              onValueChange={(value) => {
                if (
                  (value !== 'password' && value !== 'token') ||
                  value === field.value
                ) {
                  return
                }
                field.onChange(value)
                form.resetField('username')
                form.resetField('password')
                form.resetField('access_token')
                form.resetField('upstream_user_id')
              }}
            >
              <FormControl>
                <SelectTrigger className='w-full'>
                  <SelectValue />
                </SelectTrigger>
              </FormControl>
              <SelectContent alignItemWithTrigger={false}>
                <SelectGroup>
                  {authItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            {authMethod === 'password' &&
              form.getValues('saved_password_kind') === props.kind && (
                <FormDescription>
                  {t(
                    "Leave both fields empty to keep this channel's saved login."
                  )}
                </FormDescription>
              )}
          </FormItem>
        )}
      />
      {authMethod === 'password' && (
        <>
          <FormField
            control={form.control}
            name='username'
            render={({ field }) => (
              <FormItem>
                <FormLabel>
                  {props.kind === 'sub2api'
                    ? t('Email address')
                    : t('Username')}
                </FormLabel>
                <FormControl>
                  <Input
                    {...field}
                    type={props.kind === 'sub2api' ? 'email' : 'text'}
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
        </>
      )}
    </>
  )
}
