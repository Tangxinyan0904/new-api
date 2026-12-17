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

import type { GuideProtocol } from './catalog'

// These targets are for manual CC Switch configuration. They do not
// automatically opt a key into a provider import or launch an external URL.
export type GuideEndpoint = GuideProtocol | 'openai-response'

export interface SwitchTarget {
  id: string
  name: string
  family: RegExp
  endpoints: readonly GuideEndpoint[]
}

const coding: readonly GuideEndpoint[] = [
  'openai',
  'openai-response',
  'anthropic',
]
const multi: readonly GuideEndpoint[] = [...coding, 'gemini']

export const ccSwitchTargets: readonly SwitchTarget[] = [
  {
    id: 'hermes',
    name: 'Hermes Agent',
    family: /gpt|claude/i,
    endpoints: coding,
  },
  { id: 'pi', name: 'Pi', family: /gpt|claude/i, endpoints: multi },
  { id: 'kimi', name: 'Kimi Code', family: /kimi/i, endpoints: multi },
  { id: 'mcode', name: 'MiniMax Code', family: /minimax/i, endpoints: coding },
  {
    id: 'dsh',
    name: 'DeepSeek Harness',
    family: /deepseek/i,
    endpoints: coding,
  },
  {
    id: 'agy',
    name: 'Antigravity',
    family: /gemini/i,
    endpoints: ['gemini', 'openai'],
  },
  { id: 'omp', name: 'Oh My Pi', family: /gpt|codex/i, endpoints: multi },
]

export function normalizeSearch(value: string) {
  return value.toLowerCase().replaceAll(/[\s._·-]/g, '')
}

export function matchingTargets(search: string) {
  const term = normalizeSearch(search)
  if (!term) return []
  // An exact name wins even if another app contains it (Pi / Oh My Pi).
  const exact = ccSwitchTargets.find(
    (app) => app.id === term || normalizeSearch(app.name) === term
  )
  if (exact) return [exact]
  return ccSwitchTargets.filter(
    (app) => app.id.includes(term) || normalizeSearch(app.name).includes(term)
  )
}
