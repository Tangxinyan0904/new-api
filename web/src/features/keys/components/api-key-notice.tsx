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
import { Megaphone } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { RichContent } from '@/components/rich-content'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { cn } from '@/lib/utils'

type ApiKeyNoticeProps = {
  notice?: string | null
  className?: string
}

export function ApiKeyNotice(props: ApiKeyNoticeProps) {
  const { t } = useTranslation()
  const notice = props.notice?.trim()

  if (!notice) return null

  return (
    <Alert
      className={cn(
        'w-72 max-w-[calc(100vw-7rem)] py-1.5 lg:w-80',
        props.className
      )}
    >
      <Megaphone aria-hidden='true' />
      <AlertTitle className='text-sm leading-5'>
        {t('API Key Notice')}
      </AlertTitle>
      <AlertDescription className='max-h-12 min-w-0 overflow-y-auto text-left text-sm leading-5 break-words [contain:paint] [&_p:not(:last-child)]:mb-1'>
        <RichContent
          breaks
          content={notice}
          className='leading-5 [&_li]:my-0 [&_p]:my-0 [&_p]:leading-5'
        />
      </AlertDescription>
    </Alert>
  )
}
