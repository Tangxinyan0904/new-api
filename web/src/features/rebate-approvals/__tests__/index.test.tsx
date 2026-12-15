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
import { createInstance } from 'i18next'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import { expect, test, vi } from 'vitest'

vi.mock('../components/rebate-approvals-table', () => ({
  RebateApprovalsTable: () => <div />,
}))

if (typeof document !== 'undefined' && document.compatMode !== 'CSS1Compat') {
  Object.defineProperty(document, 'compatMode', {
    configurable: true,
    value: 'CSS1Compat',
  })
}

const { RebateApprovals } = await import('../index')

test('keeps original rebate approvals separate under the localized activity approvals title', async () => {
  const i18n = createInstance()
  await i18n.init({
    lng: 'fr',
    resources: {
      fr: {
        translation: {
          'Activity approvals': 'Approbations des activités',
          'Rebate Approvals': 'Approbation des remises',
          'Activity credit approvals': 'Approbation des crédits d’activité',
        },
      },
    },
  })

  const markup = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <RebateApprovals />
    </I18nextProvider>
  )

  expect(markup).toContain('Approbations des activités')
  expect(markup).toContain('Approbation des remises')
  expect(markup).toContain('Approbation des crédits d’activité')
})
