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

import { useTranslation } from 'react-i18next'

import { Field, FieldLabel } from '@/components/ui/field'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'

import type { GuideAddress } from './guide-context'

export function GuideAddressField({ address }: { address: GuideAddress }) {
  const { t } = useTranslation()
  return (
    <Field className='guide-address-field'>
      <FieldLabel htmlFor='setup-address'>{t('API address')}</FieldLabel>
      <NativeSelect
        id='setup-address'
        value={address.baseURL}
        title={address.baseURL}
        aria-describedby='guide-address-value'
        onChange={(e) => address.setBaseURL(e.target.value)}
      >
        {address.addresses.map((a) => (
          <NativeSelectOption key={a.url} value={a.url}>
            {a.name && a.name !== a.url ? `${a.name} · ${a.url}` : a.url}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <code
        dir='ltr'
        id='guide-address-value'
        className='guide-address-value text-muted-foreground text-xs wrap-anywhere'
      >
        {address.baseURL}
      </code>
    </Field>
  )
}
