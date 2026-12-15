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
import { Switch } from '@/components/ui/switch'

import {
  SettingsControlChildren,
  SettingsControlGroup,
  SettingsFormGrid,
  SettingsSwitchContent,
  SettingsSwitchItem,
} from '../components/settings-form-layout'
import type { EmailFormValues } from './email-settings-schema'

export function SupportNotificationFields(props: { disabled: boolean }) {
  const { t } = useTranslation()
  const { control } = useFormContext<EmailFormValues>()
  const [enabled, configured] = useWatch({
    control,
    name: ['SupportWebhookEnabled', 'SupportWebhookConfigured'],
  })

  return (
    <SettingsControlGroup className='p-4'>
      <FormField
        control={control}
        name='TicketAdminEmail'
        render={({ field }) => (
          <FormItem>
            <FormLabel>{t('Admin email for tickets and invoices')}</FormLabel>
            <FormControl>
              <Input {...field} type='email' disabled={props.disabled} />
            </FormControl>
            <FormDescription>
              {t(
                'New tickets, user replies and invoice requests go to this address. Leave blank to disable email here.'
              )}
            </FormDescription>
            <FormMessage />
          </FormItem>
        )}
      />
      <FormField
        control={control}
        name='SupportWebhookEnabled'
        render={({ field }) => (
          <SettingsSwitchItem className='border-t pb-0'>
            <SettingsSwitchContent>
              <FormLabel>{t('Admin Webhook')}</FormLabel>
              <FormDescription>
                {configured && !enabled
                  ? t('Saving will remove the Webhook URL and secret.')
                  : t(
                      'Send the same alerts as JSON by HTTP POST, with or without email.'
                    )}
              </FormDescription>
            </SettingsSwitchContent>
            <FormControl>
              <Switch
                checked={field.value}
                onCheckedChange={field.onChange}
                disabled={props.disabled}
              />
            </FormControl>
          </SettingsSwitchItem>
        )}
      />
      {enabled && (
        <SettingsControlChildren>
          <SettingsFormGrid className='items-start'>
            <FormField
              control={control}
              name='SupportWebhookURL'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Webhook URL')}</FormLabel>
                  <FormControl>
                    <PasswordInput
                      {...field}
                      autoComplete='new-password'
                      disabled={props.disabled}
                      placeholder={t('https://example.com/webhook')}
                    />
                  </FormControl>
                  {configured && (
                    <FormDescription>
                      {t(
                        'Configured. Leave both fields blank to keep the saved Webhook.'
                      )}
                    </FormDescription>
                  )}
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={control}
              name='SupportWebhookSecret'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Webhook secret')}</FormLabel>
                  <FormControl>
                    <PasswordInput
                      {...field}
                      autoComplete='new-password'
                      disabled={props.disabled}
                      placeholder={t('Optional')}
                    />
                  </FormControl>
                  <FormDescription>
                    {t(
                      'Enter a secret with the URL to sign requests using HMAC-SHA256. A new URL without a secret disables signing.'
                    )}
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
          </SettingsFormGrid>
        </SettingsControlChildren>
      )}
    </SettingsControlGroup>
  )
}
