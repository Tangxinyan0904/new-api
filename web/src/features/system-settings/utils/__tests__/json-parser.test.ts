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
import { expect, it } from 'vitest'

import { getJsonError } from '../../integrations/utils'
import { validateJsonString } from '../../models/utils'
import { extractJsonErrorPosition } from '../json-parser'

it('reports the same one-based position across integration and model settings', () => {
  const input = '{\n  "rate": 0.5,\n}'
  expect(getJsonError(input)).toContain('line 3, column 1')
  expect(validateJsonString(input).error).toMatchObject({
    type: 'syntax',
    line: 3,
    column: 1,
  })
})

it('handles both JSON error formats, including an error at the start of the first line', () => {
  expect(
    extractJsonErrorPosition(new SyntaxError('at position 0'), '!')
  ).toEqual({ position: 0, line: 1, column: 1 })
  expect(
    extractJsonErrorPosition(new SyntaxError('at line 3 column 8'), '')
  ).toEqual({ line: 3, column: 8 })
  expect(
    extractJsonErrorPosition(new SyntaxError('at position 5'), '[\r\n  !]')
  ).toEqual({ position: 5, line: 2, column: 3 })
})
