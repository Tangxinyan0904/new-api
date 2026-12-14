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
import { fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { Turnstile } from '../turnstile'

afterEach(() => {
  document.querySelector('script#cf-turnstile')?.remove()
  vi.unstubAllGlobals()
})

it('allows a new form to reload the challenge after a network failure', () => {
  const expire = vi.fn()
  const verify = vi.fn()
  const form = render(
    <Turnstile siteKey='demo' onVerify={verify} onExpire={expire} />
  )
  const loader = document.querySelector('script#cf-turnstile')
  if (!loader) throw new Error('Expected the Turnstile loader')
  fireEvent.error(loader)
  expect(expire).toHaveBeenCalledTimes(1)
  expect(verify).not.toHaveBeenCalled()
  form.unmount()
  render(<Turnstile siteKey='demo' onVerify={verify} />)
  const retry = document.querySelector('script#cf-turnstile')
  expect(retry).toBeInTheDocument()
  expect(retry).not.toBe(loader)
})

it('uses the latest callbacks when remounted while the challenge script loads', () => {
  const first = vi.fn()
  const second = vi.fn()
  const expire = vi.fn()
  const initial = render(<Turnstile siteKey='demo' onVerify={first} />)
  const script = document.querySelector('script#cf-turnstile')
  if (!script) throw new Error('Expected the Turnstile loader')
  initial.unmount()
  const current = render(
    <Turnstile siteKey='demo' onVerify={second} onExpire={expire} />
  )
  expect(document.querySelectorAll('script#cf-turnstile')).toHaveLength(1)
  const renderWidget = vi.fn(
    (
      _el: HTMLElement,
      _options: {
        callback: (value: string) => void
        'error-callback': () => void
        'expired-callback': () => void
      }
    ) => 'demo-widget'
  )
  const remove = vi.fn()
  vi.stubGlobal('turnstile', { render: renderWidget, remove })
  fireEvent.load(script)
  expect(renderWidget).toHaveBeenCalledTimes(1)
  const options = renderWidget.mock.calls[0][1]
  options['expired-callback']()
  options['error-callback']()
  expect(expire).toHaveBeenCalledTimes(2)
  expect(second).not.toHaveBeenCalled()
  options.callback('local-test')
  expect(second).toHaveBeenCalledWith('local-test')
  expect(first).not.toHaveBeenCalled()
  current.unmount()
  expect(remove).toHaveBeenCalledWith('demo-widget')
  options.callback('late')
  expect(second).toHaveBeenCalledTimes(1)
})
