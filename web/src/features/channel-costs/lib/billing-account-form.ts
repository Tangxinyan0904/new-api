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
import { z } from 'zod'

import type { SharedBillingAccount } from '../types'
import { MAX_UPSTREAM_USD_RATE } from './upstream-billing-form'

export function normalizePanelURL(value: string) {
  return value.trim().replace(/\/+$/, '')
}

export function billingAccountSchema(account: SharedBillingAccount | null) {
  return z
    .object({
      name: z.string().trim().min(1, 'Enter a name').max(128),
      kind: z.enum(['newapi', 'sub2api']),
      panel_url: z
        .string()
        .trim()
        .refine((value) => {
          try {
            const u = new URL(value)
            return (
              value.startsWith('https://') &&
              !u.username &&
              !u.password &&
              !/[?#\\\s]/.test(value)
            )
          } catch {
            return false
          }
        }, 'Enter a valid HTTPS billing panel URL without credentials, query parameters or a fragment.'),
      usd_rate: z
        .number({
          error: 'The dollar rate must be greater than 0 and at most 100',
        })
        .positive('The dollar rate must be greater than 0 and at most 100')
        .max(
          MAX_UPSTREAM_USD_RATE,
          'The dollar rate must be greater than 0 and at most 100'
        ),
      channel_ids: z.array(z.number().int().positive()),
      username: z.string().trim(),
      password: z.string(),
    })
    .superRefine((v, ctx) => {
      if (
        account &&
        account.kind === v.kind &&
        normalizePanelURL(account.panel_url) ===
          normalizePanelURL(v.panel_url) &&
        !v.username &&
        !v.password
      ) {
        return
      }
      if (
        !v.username ||
        (v.kind === 'sub2api' && !z.email().safeParse(v.username).success)
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['username'],
          message:
            v.kind === 'sub2api'
              ? 'Invalid email address'
              : 'Enter your username',
        })
      }
      if (!v.password) {
        ctx.addIssue({
          code: 'custom',
          path: ['password'],
          message: 'Please enter your password',
        })
      }
    })
}
