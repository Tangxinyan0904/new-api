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
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import { acceptInvitation } from './invitation'

afterEach(() => {
  vi.restoreAllMocks()
})

it('captures a short link or old invitation without trusting unrelated URLs', async () => {
  const post = vi
    .spyOn(api, 'post')
    .mockResolvedValue({ data: { success: true, data: { active: true } } })
  expect(await acceptInvitation('/i/First_A?aff=second')).toBe(true)
  expect(await acceptInvitation('/sign-up?aff=Old-1')).toBe(true)
  expect(await acceptInvitation('/pricing?aff=Friend')).toBe(false)
  expect(await acceptInvitation('/i/one/two')).toBe(false)
  expect(await acceptInvitation('/i/%2F')).toBe(false)
  expect(await acceptInvitation('https://another.example/i/Third')).toBe(false)
  expect(await acceptInvitation('/sign-up')).toBe(false)
  expect(post.mock.calls.map(([url, data]) => [url, data])).toEqual([
    ['/api/user/invitation', { code: 'First_A' }],
    ['/api/user/invitation', { code: 'Old-1' }],
    ['/api/user/invitation', { code: 'Friend' }],
  ])
  post.mockRejectedValueOnce(new Error('Unavailable'))
  await expect(acceptInvitation('/i/Retry')).rejects.toThrow('Unavailable')
})
