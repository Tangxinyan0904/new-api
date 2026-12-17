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

import {
  ArrowRightLeft,
  MessageCircleMore,
  MessagesSquare,
  Send,
} from 'lucide-react'

import { getLobeIcon } from '@/lib/lobe-icon'

import type { ClientGuide } from './catalog'

const symbols: Record<string, typeof MessagesSquare> = {
  'ccswitch-ecosystem': ArrowRightLeft,
  chatbox: MessageCircleMore,
  kelivo: Send,
  rikkahub: MessagesSquare,
}

export function GuideBrand({ client }: { client: ClientGuide }) {
  const Icon = symbols[client.id] ?? MessagesSquare
  return (
    <span aria-hidden='true' className='guide-emblem' data-client={client.id}>
      {client.icon ? getLobeIcon(client.icon, 30) : <Icon className='size-6' />}
    </span>
  )
}
