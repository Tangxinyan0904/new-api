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
import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'

import { GuideKeyPicker } from '@/features/agent-setup/guide-key-picker'
import { GuidePage } from '@/features/agent-setup/guide-page'
import { useAuthStore } from '@/stores/auth-store'

export const Route = createFileRoute('/docs/')({
  validateSearch: z.object({
    page: z.literal('agent-setup').optional().catch(undefined),
    agent: z
      .string()
      .regex(/^[a-z0-9-]{1,40}$/)
      .optional()
      .catch(undefined),
  }),
  component: GuideRoute,
})

function GuideRoute() {
  const { agent } = Route.useSearch()
  const navigate = Route.useNavigate()
  const id = useAuthStore((s) => s.auth.user?.id)
  const sid = useAuthStore((s) => s.auth.session?.sid)
  return (
    <GuidePage
      key={JSON.stringify([id, sid])}
      agent={agent}
      onAgentChange={(next) =>
        void navigate({ search: { page: 'agent-setup', agent: next } })
      }
      renderKeyPicker={
        id ? (apply) => <GuideKeyPicker onChange={apply} /> : undefined
      }
    />
  )
}
