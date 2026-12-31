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
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import i18next from 'i18next'
import { afterEach, expect, it, vi } from 'vitest'

import { toIntlLocale } from '@/i18n/languages'
import { api } from '@/lib/api'

import type { InvoiceTerms } from '../api'
import { ApplicationForm } from '../application-form'
import { invoiceCents, invoiceFeeCents, formatInvoiceRate } from '../form'

function application(
  available = 3505,
  minimum = 0,
  shortfall = 0,
  terms?: InvoiceTerms
) {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  })
  function view(terms?: InvoiceTerms) {
    return (
      <QueryClientProvider client={client}>
        <ApplicationForm
          summary={{
            available_cents: available,
            terms,
            minimum_recharge_cents: minimum,
            recharge_shortfall_cents: shortfall,
            paid_cents: 3505,
            consumed_cents: available,
            manual_cents: 0,
            adjustment_cents: 0,
            reserved_cents: 0,
            issued_cents: 0,
          }}
        />
      </QueryClientProvider>
    )
  }
  const { rerender } = render(view(terms))
  return (next: InvoiceTerms) => rerender(view(next))
}
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
it('applies for the full available amount in cents with the chosen date and supporting files', async () => {
  const user = userEvent.setup()
  const post = vi
    .spyOn(api, 'post')
    .mockResolvedValue({ data: { success: true } })
  application()
  await user.click(screen.getByRole('button', { name: 'Use full amount' }))
  expect(screen.getByLabelText('Invoice amount (CNY)')).toHaveValue('35.05')
  fireEvent.change(screen.getByLabelText('Requested issue date'), {
    target: { value: '2030-02-01' },
  })
  await user.type(
    screen.getByLabelText('Contact method'),
    'finance@example.test'
  )
  const file = new File(['x'], 'billing.png', { type: 'image/png' })
  await user.upload(screen.getByLabelText('Supporting images'), file)
  await user.click(screen.getByRole('button', { name: 'Submit application' }))
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
  const [path, body] = post.mock.calls[0]
  expect(path).toBe('/api/invoice/self')
  expect(Object.fromEntries((body as FormData).entries())).toMatchObject({
    amount_cents: '3505',
    contact: 'finance@example.test',
    expected_date: '2030-02-01',
    details: '',
  })
  expect((body as FormData).has('confirmation')).toBe(false)
  expect((body as FormData).has('fee_cents')).toBe(false)
  expect((body as FormData).getAll('files')).toEqual([file])
})
it('keeps an above-balance application on the form without submitting', async () => {
  const user = userEvent.setup()
  const post = vi.spyOn(api, 'post')
  application()
  await user.type(screen.getByLabelText('Invoice amount (CNY)'), '35.06')
  await user.click(screen.getByRole('button', { name: 'Submit application' }))
  expect(
    await screen.findByText(
      'Enter an amount within the available invoice balance.'
    )
  ).toBeInTheDocument()
  expect(post).not.toHaveBeenCalled()
})
it('shows the threshold and missing amount and blocks an otherwise funded application', () => {
  application(3505, 4000, 495)
  expect(
    screen.getByText(/40.00.*in total eligible top-ups/)
  ).toBeInTheDocument()
  expect(screen.getByRole('status')).toHaveTextContent('4.95')
  expect(
    screen.getByRole('button', { name: 'Submit application' })
  ).toBeDisabled()
})
it('allows an application when lifetime top-ups meet the minimum and remaining allowance is smaller', () => {
  application(100, 3505, 0)
  expect(
    screen.getByRole('button', { name: 'Submit application' })
  ).toBeEnabled()
  expect(screen.queryByRole('status')).not.toBeInTheDocument()
})
it('shows no invoiceable spending when a fully funded user has not consumed any quota', () => {
  application(0, 3505)
  const allowance = screen.getByRole('region', { name: 'Available to invoice' })
  expect(within(allowance).getByText('Total consumption (CNY)')).toBeVisible()
  expect(within(allowance).queryByText('¥35.05')).toBeNull()
  const eligibility = screen.getByRole('region', { name: 'Top-up eligibility' })
  expect(within(eligibility).getByText('¥35.05')).toBeVisible()
  expect(screen.queryByRole('status')).toBeNull()
  expect(
    screen.getByRole('button', { name: 'Submit application' })
  ).toBeDisabled()
})
it.each([
  ['1.01', 101],
  ['0.01', 1],
  ['-0.04', -4],
  ['0.001', Number.NaN],
  ['1e8', Number.NaN],
  ['90071992547409.92', Number.NaN],
])('parses %s as exact cents', (input, cents) => {
  expect(invoiceCents(String(input))).toBe(cents)
})

const fees = {
  lower_cents: 10000,
  upper_cents: 50000,
  first_fee_cents: 200,
  second_fee_cents: 500,
  rate_bps: 250,
}
const token = {
  revision: 'version1',
  submission_id: 'abcdef0123456789abcdef0123456789',
}
const agreement = {
  agreement: 'Keep the original terms.\nSecond line.',
  confirmation_text: '我已阅读完成并知晓协议内容',
}

it.each([
  [9999, 200],
  [10000, 500],
  [50000, 500],
  [50001, 1250],
  [50020, 1251],
  [Number.MAX_SAFE_INTEGER, 225179981368525],
])('quotes the fee for %d cents as %d cents', (amount, expected) => {
  expect(invoiceFeeCents(amount, fees)).toBe(expected)
})

it('blocks the application before confirmation when the quoted fee exceeds the wallet budget', () => {
  application(50020, 0, 0, { ...token, fees, max_fee_cents: 500 })
  const input = screen.getByLabelText('Invoice amount (CNY)')
  const submit = screen.getByRole('button', { name: 'Submit application' })
  fireEvent.change(input, { target: { value: '500.01' } })
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Insufficient wallet balance for the invoice fee.'
  )
  expect(submit).toBeDisabled()
  fireEvent.change(input, { target: { value: '500' } })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(submit).toBeEnabled()
})

async function reviewApplication(terms: InvoiceTerms) {
  const user = userEvent.setup()
  const refresh = application(50020, 0, 0, terms)
  await user.click(screen.getByRole('button', { name: 'Use full amount' }))
  await user.type(screen.getByLabelText('Contact method'), 'Finance')
  await user.type(screen.getByLabelText('Invoice title and details'), 'ACME')
  await user.click(screen.getByRole('button', { name: 'Submit application' }))
  return {
    user,
    refresh,
    dialog: within(await screen.findByRole('alertdialog')),
  }
}

it('retries an uncertain debit under the original submission ID despite a summary refresh', async () => {
  const post = vi
    .spyOn(api, 'post')
    .mockRejectedValueOnce(new Error('Connection lost'))
    .mockRejectedValue({ response: { status: 409 } })
  const { user, dialog, refresh } = await reviewApplication({ ...token, fees })
  await user.click(dialog.getByRole('button', { name: 'Confirm and submit' }))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  refresh({ ...token, fees, submission_id: 'deadbeef0123456789abcdef01234567' })
  await user.click(screen.getByRole('button', { name: 'Submit application' }))
  await user.click(
    await screen.findByRole('button', { name: 'Confirm and submit' })
  )
  await waitFor(() => expect(post).toHaveBeenCalledTimes(2))
  for (const [, form] of post.mock.calls) {
    expect((form as FormData).get('submission_id')).toBe(token.submission_id)
  }
})

it('requires exact agreement text before sending the quoted fee and refreshing the wallet', async () => {
  const post = vi
    .spyOn(api, 'post')
    .mockResolvedValue({ data: { success: true } })
  const get = vi
    .spyOn(api, 'get')
    .mockResolvedValue({ data: { success: true, data: { id: 1, quota: 80 } } })
  const { user, dialog } = await reviewApplication({
    ...token,
    fees,
    ...agreement,
  })
  expect(dialog.getByText(/Keep the original terms/)).toHaveTextContent(
    'Second line.'
  )
  expect(dialog.getByText('¥12.51')).toBeVisible()
  const confirm = dialog.getByRole('button', { name: 'Confirm and submit' })
  const input = dialog.getByRole('textbox', {
    name: 'Type the confirmation text here',
  })
  expect(input).not.toHaveFocus()
  expect(confirm).toBeDisabled()
  fireEvent.change(input, {
    target: { value: `${agreement.confirmation_text} ` },
  })
  expect(input).toHaveAttribute('aria-invalid', 'true')
  expect(confirm).toBeDisabled()
  expect(post).not.toHaveBeenCalled()
  fireEvent.change(input, { target: { value: agreement.confirmation_text } })
  await user.click(confirm)
  await waitFor(() =>
    expect(get).toHaveBeenCalledWith('/api/user/self', expect.anything())
  )
  expect(post).toHaveBeenCalledOnce()
  expect(
    Object.fromEntries((post.mock.calls[0][1] as FormData).entries())
  ).toMatchObject({
    amount_cents: '50020',
    fee_cents: '1251',
    confirmation: agreement.confirmation_text,
    terms_revision: token.revision,
    submission_id: token.submission_id,
  })
  expect(screen.queryByRole('alertdialog')).toBeNull()
})

it('lets the applicant cancel and review a new fee without requiring an agreement', async () => {
  const post = vi.spyOn(api, 'post').mockResolvedValue({
    data: {
      success: false,
      message: 'Insufficient wallet balance for the invoice fee.',
    },
  })
  const { user, dialog } = await reviewApplication({ ...token, fees })
  expect(dialog.queryByRole('textbox')).toBeNull()
  await user.click(dialog.getByRole('button', { name: 'Cancel' }))
  expect(post).not.toHaveBeenCalled()
  const amount = screen.getByLabelText('Invoice amount (CNY)')
  fireEvent.change(amount, { target: { value: '100' } })
  expect(screen.getByRole('status')).toHaveTextContent('¥5.00')
  await user.click(screen.getByRole('button', { name: 'Submit application' }))
  await user.click(
    await screen.findByRole('button', { name: 'Confirm and submit' })
  )
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  expect(post).toHaveBeenCalledOnce()
  expect((post.mock.calls[0][1] as FormData).get('fee_cents')).toBe('500')
  expect((post.mock.calls[0][1] as FormData).has('confirmation')).toBe(false)
  expect(amount).toHaveValue('100')
})

it('clears agreement-only confirmation when it is dismissed and re-opened', async () => {
  const { user, dialog } = await reviewApplication({ ...token, ...agreement })
  expect(dialog.queryByText('Invoice fee')).toBeNull()
  fireEvent.change(dialog.getByRole('textbox'), {
    target: { value: agreement.confirmation_text },
  })
  expect(
    dialog.getByRole('button', { name: 'Confirm and submit' })
  ).toBeEnabled()
  await user.keyboard('{Escape}')
  await user.click(screen.getByRole('button', { name: 'Submit application' }))
  const reopened = within(await screen.findByRole('alertdialog'))
  expect(reopened.getByRole('textbox')).toHaveValue('')
  expect(
    reopened.getByRole('button', { name: 'Confirm and submit' })
  ).toBeDisabled()
})

it.each(['zhCN', 'zhTW', 'en', 'fr', 'ja', 'ru', 'vi', 'not_a_locale'])(
  'preserves exchange rate precision for %s',
  (language) => {
    const value = formatInvoiceRate(6.78345, toIntlLocale(language))
    expect(value).toMatch(/^6[.,]78345$/)
  }
)

it('updates fee displays when the language changes', async () => {
  const original = i18next.language
  application(50020, 0, 0, { ...token, fees, cny_per_usd: 6.78345 })
  fireEvent.change(screen.getByLabelText('Invoice amount (CNY)'), {
    target: { value: '500.20' },
  })
  expect(screen.getByRole('status')).toHaveTextContent('12.51')
  try {
    await act(async () => {
      await i18next.changeLanguage('fr')
    })
    expect(screen.getByRole('status')).toHaveTextContent('12,51')
    expect(screen.getByText(/6,78345/)).toBeInTheDocument()
  } finally {
    await act(async () => {
      await i18next.changeLanguage(original)
    })
  }
})
