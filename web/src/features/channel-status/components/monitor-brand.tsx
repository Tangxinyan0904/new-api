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
import { Layers } from 'lucide-react'

import { getLobeIcon } from '@/lib/lobe-icon'
import { cn } from '@/lib/utils'

const brands = [
  { pattern: /codex/i, icon: 'Codex.Color', bg: 'bg-blue-50' },
  { pattern: /claude|anthropic/i, icon: 'Claude.Color', bg: 'bg-orange-50' },
  { pattern: /gemini/i, icon: 'Gemini.Color', bg: 'bg-violet-50' },
  { pattern: /gpt|openai/i, icon: 'OpenAI', bg: 'bg-slate-100' },
  { pattern: /deepseek/i, icon: 'DeepSeek.Color', bg: 'bg-blue-50' },
  { pattern: /kimi/i, icon: 'Kimi.Color', bg: 'bg-slate-800' },
]

export function MonitorBrand(props: { name: string }) {
  const brand = brands.find((item) => item.pattern.test(props.name))
  return (
    <span
      aria-hidden='true'
      className={cn(
        'inline-flex size-10 shrink-0 items-center justify-center rounded-2xl text-slate-800 [&_svg]:size-6!',
        brand?.bg ?? 'bg-pink-50'
      )}
    >
      {brand ? (
        getLobeIcon(brand.icon, 25)
      ) : (
        <Layers className='size-5 text-pink-600' />
      )}
    </span>
  )
}
