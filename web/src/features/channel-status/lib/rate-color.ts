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
import type { CSSProperties } from 'react'

// Give the upper end more of the hue range so small changes near 100%
// remain visible. Interpolate in OKLCH, using darker colors for text.
export function rateColorStyle(rate: number | null): CSSProperties | undefined {
  if (rate === null || !Number.isFinite(rate)) return undefined
  const percent = Math.min(100, Math.max(0, rate))
  // Red at 0%, orange at 60%, yellow at 85%, yellow-green at 95%, green at 100%.
  let hue: number
  if (percent <= 60) hue = 18 + percent * 0.5
  else if (percent <= 85) hue = 48 + (percent - 60) * 1.8
  else if (percent <= 95) hue = 93 + (percent - 85) * 3.4
  else hue = 127 + (percent - 95) * 6
  return { '--rate-hue': hue } as CSSProperties
}

export const rateTextClass =
  'text-[color:oklch(0.48_0.14_var(--rate-hue))] dark:text-[color:oklch(0.81_0.14_var(--rate-hue))]'
export const rateBarClass = 'text-[color:oklch(0.735_0.155_var(--rate-hue))]'
