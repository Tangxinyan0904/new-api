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
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createInstance } from 'i18next'
import { useState } from 'react'
import { I18nextProvider } from 'react-i18next'
import { toast } from 'sonner'
import { expect, test, vi } from 'vitest'

import { api } from '@/lib/api'

import { SettingsPageProvider } from '../../components/settings-page-context'
import { RateLimitSection } from '../rate-limit-section'
import type { RateLimitFormValues } from '../types'

const i18n = createInstance()
await i18n.init({
  lng: 'en',
  resources: {
    en: {
      translation: {
        'Failed to save rate limits': 'translated:Failed to save rate limits',
      },
    },
  },
})

const defaultValues: RateLimitFormValues = {
  ModelRequestRateLimitEnabled: true,
  ModelRequestRateLimitDurationMinutes: 1,
  ModelRequestRateLimitCount: 100,
  ModelRequestRateLimitSuccessCount: 50,
  ModelRequestRateLimitGroup: '{"default":[100,50]}',
  ModelRequestRateLimitUser: '{}',
  ModelRequestRateLimitDistillationEnabled: false,
  ModelRequestRateLimitDistillationThreshold: 0,
  ModelRequestRateLimitDistillationRPM: 0,
  ModelRequestRateLimitDistillationPenaltyMinutes: 0,
  ModelRequestRateLimitDistillationObservationMinutes: 0,
}

function RateLimitPage() {
  const [actions, setActions] = useState<HTMLDivElement | null>(null)
  return (
    <SettingsPageProvider actionsContainer={actions}>
      <div ref={setActions} />
      <RateLimitSection defaultValues={defaultValues} />
    </SettingsPageProvider>
  )
}

function renderSection() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  vi.spyOn(api, 'get').mockResolvedValue({
    data: {
      success: true,
      data: { items: [], total: 0, page: 1, page_size: 20 },
    },
  })
  const put = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  const user = userEvent.setup()
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <RateLimitPage />
      </QueryClientProvider>
    </I18nextProvider>
  )
  return { user, put }
}

test('adding a group stages its limits until the page saves both groups once', async () => {
  const saved = vi.spyOn(toast, 'success')
  const { user, put } = renderSection()
  await user.click(screen.getByRole('button', { name: 'Add group' }))
  const dialog = within(await screen.findByRole('dialog'))
  await user.type(dialog.getByRole('textbox'), 'GPT官key')
  const [total, success] = dialog.getAllByRole('spinbutton')
  expect(total).toHaveValue(0)
  await user.tripleClick(success)
  await user.keyboard('1050')
  expect(success).toHaveValue(1050)
  await user.click(dialog.getByRole('button', { name: 'Add' }))

  await waitFor(() =>
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  )
  expect(put).not.toHaveBeenCalled()
  expect(saved).not.toHaveBeenCalled()
  expect(screen.getByText('GPT官key')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Save rate limits' }))
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1))
  expect(put).toHaveBeenCalledTimes(1)
  const [path, settings] = put.mock.calls[0]
  expect(path).toBe('/api/rate-limit')
  expect(
    JSON.parse((settings as RateLimitFormValues).ModelRequestRateLimitGroup)
  ).toEqual({
    default: [100, 50],
    GPT官key: [0, 1050],
  })
})

test('pressing Enter to update a group only stages the edit', async () => {
  const { user, put } = renderSection()
  await user.click(screen.getByRole('button', { name: 'Edit' }))
  const dialog = within(await screen.findByRole('dialog'))
  const success = dialog.getAllByRole('spinbutton')[1]
  await user.tripleClick(success)
  await user.keyboard('1050')
  dialog.getByRole('button', { name: 'Update' }).focus()
  await user.keyboard('{Enter}')

  await waitFor(() =>
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  )
  expect(put).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Save rate limits' }))
  await waitFor(() => expect(put).toHaveBeenCalledTimes(1))
  const settings = put.mock.calls[0][1] as RateLimitFormValues
  expect(JSON.parse(settings.ModelRequestRateLimitGroup)).toEqual({
    default: [100, 1050],
  })
})

test('submitting an invalid group cannot save the surrounding rate limits', async () => {
  const { user, put } = renderSection()
  await user.click(screen.getByRole('button', { name: 'Add group' }))
  const dialog = within(await screen.findByRole('dialog'))
  await user.click(dialog.getByRole('button', { name: 'Add' }))
  expect(await dialog.findByText('Group name is required')).toBeVisible()
  expect(put).not.toHaveBeenCalled()
})

test('translates a server-provided save error before displaying it', async () => {
  const error = vi.spyOn(toast, 'error')
  const { user, put } = renderSection()
  put.mockResolvedValueOnce({
    data: { success: false, message: 'Failed to save rate limits' },
  })
  await user.click(screen.getByRole('button', { name: 'Save rate limits' }))
  await waitFor(() =>
    expect(error).toHaveBeenCalledWith('translated:Failed to save rate limits')
  )
})
