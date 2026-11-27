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
import type { WheelPrize } from './api'

const tones = [
  '#74b9f2',
  '#ff9ebc',
  '#b29ce8',
  '#7ccab7',
  '#fab57d',
  '#7cd2e9',
] as const

export function wheelSectors(prizes: WheelPrize[]) {
  const weight = prizes.reduce((total, prize) => total + prize.weight, 0)
  let start = 0
  return prizes.map((prize, index) => {
    const sweep = (360 * prize.weight) / weight
    const sector = {
      ...prize,
      start,
      sweep,
      center: start + sweep / 2,
      fill: `color-mix(in oklab, ${tones[index % tones.length]} var(--wheel-tint, 67%), var(--card))`,
    }
    start += sweep
    return sector
  })
}
