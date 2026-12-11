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

import { downloadInvoiceFile } from '../api'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
it('downloads the receipt using the authenticated self endpoint and releases the private blob URL', async () => {
  vi.useFakeTimers()
  const file = new Blob(['pdf'], { type: 'application/pdf' })
  const get = vi.spyOn(api, 'get').mockResolvedValue({ data: file })
  const revokeObjectURL = vi.fn()
  vi.stubGlobal(
    'URL',
    Object.assign(class extends URL {}, {
      createObjectURL: vi.fn(() => 'blob:invoice-test'),
      revokeObjectURL,
    })
  )
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, 'click')
    .mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.download).toBe('bill.pdf')
      expect(this.href).toBe('blob:invoice-test')
      expect(this.isConnected).toBe(true)
    })
  await downloadInvoiceFile('self', 12, {
    id: 7,
    name: 'bill.pdf',
    kind: 'receipt',
  })
  expect(get).toHaveBeenCalledWith('/api/invoice/self/12/files/7', {
    responseType: 'blob',
  })
  expect(click).toHaveBeenCalledOnce()
  await vi.runAllTimersAsync()
  expect(revokeObjectURL).toHaveBeenCalledWith('blob:invoice-test')
})
it('does not download an authorization error page as a receipt', async () => {
  vi.spyOn(api, 'get').mockResolvedValue({
    data: new Blob(['error'], { type: 'text/html' }),
  })
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click')
  await expect(
    downloadInvoiceFile('admin', 4, {
      id: 9,
      name: 'bill.pdf',
      kind: 'receipt',
    })
  ).rejects.toThrow()
  expect(click).not.toHaveBeenCalled()
})
