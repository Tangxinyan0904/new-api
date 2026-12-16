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

import { RichContent } from '@/components/rich-content'

import type { ActivityName } from '../api'

type ActivityRulesProps = {
  activity: ActivityName
  notice?: string
  limit?: string
}

export function ActivityRules(props: ActivityRulesProps) {
  const { t } = useTranslation()
  const notice = props.notice?.trim()

  if (notice) {
    return (
      <div className='min-w-0 space-y-2 text-sm'>
        {props.limit && <p className='text-muted-foreground'>{props.limit}</p>}
        <div className='min-w-0 overflow-x-auto [overflow-wrap:anywhere] [contain:paint]'>
          <RichContent
            content={notice}
            breaks
            className='text-sm leading-relaxed'
          />
        </div>
      </div>
    )
  }

  const rules: string[] = props.limit ? [props.limit] : []
  switch (props.activity) {
    case 'wheel':
      rules.push(
        t(
          'Only the amount credited by online top-ups during the activity counts.'
        ),
        t(
          'Spin during the activity. Unused spins and progress carry over when it reopens.'
        )
      )
      break
    case 'cashback':
      rules.push(
        t(
          'Only net wallet charges settled during the activity count. Holds, refunds, failed calls and subscription usage are excluded.'
        ),
        t(
          'Each user’s first eligible API charge of the day sets their rate and daily cap.'
        ),
        t(
          'Claim yesterday’s cashback once before midnight Beijing time. Missed rewards do not roll over and cannot be claimed later. The final day’s cashback is available the next day.'
        )
      )
      break
    case 'invite':
      rules.push(
        t(
          'Friends invited before the activity also qualify. Only top-ups completed during the activity earn rebates. Earlier payments are never counted retroactively.'
        ),
        t(
          'Pausing, extending or editing the rate keeps each friend’s used allowance. Only starting a new period resets it.'
        ),
        t(
          'Registration bonuses are unchanged. Earned rewards can still be transferred under the usual rules when the activity is closed.'
        )
      )
      break
  }
  if (props.activity !== 'invite') {
    rules.push(
      t(
        'Rewards go to your activity credit. Request a transfer to your wallet for administrator approval.'
      )
    )
  }

  return (
    <ul className='text-muted-foreground list-disc space-y-1 ps-4 text-sm leading-relaxed'>
      {rules.map((rule) => (
        <li key={rule}>{rule}</li>
      ))}
    </ul>
  )
}
