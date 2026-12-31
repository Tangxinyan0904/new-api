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
import { api } from '@/lib/api'
import { requireServerSuccess } from '@/lib/server-error-message'

type InvitationStatus = {
  active: boolean
  require_approval: boolean
}

const endpoint = '/api/user/invitation'

export async function getInvitationStatus(signal: AbortSignal) {
  const { data } = await api.get<{ success: boolean; data: InvitationStatus }>(
    endpoint,
    {
      signal,
      disableDuplicate: true,
      skipAuthRefresh: true,
      skipErrorHandler: true,
    }
  )
  return requireServerSuccess(data).data
}

// Capture before rendering registration, including visits via old ?aff links.
// Only the server receives the opaque cookie. Two tabs cannot replace one
// another's first link on browsers with Web Locks.
export async function acceptInvitation(href: string) {
  if (window.self !== window.top) return false
  const url = new URL(href, window.location.origin)
  if (url.origin !== window.location.origin) return false
  const link = /^\/i\/([a-zA-Z0-9_-]{1,32})\/?$/.exec(url.pathname)
  const code = link?.[1] ?? url.searchParams.get('aff')?.trim()
  if (!code || !/^[a-zA-Z0-9_-]{1,32}$/.test(code)) return false

  const capture = async () => {
    const { data } = await api.post(
      endpoint,
      { code },
      { skipAuthRefresh: true, skipErrorHandler: true }
    )
    requireServerSuccess(data)
  }
  if (navigator.locks) {
    await navigator.locks.request('registration-invitation', capture)
  } else {
    await capture()
  }
  return !!link || url.pathname === '/sign-up'
}
