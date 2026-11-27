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
  ['#2c4467', '#fff8e9'],
  ['#f4cf84', '#3c2e1e'],
  ['#227b79', '#ffffee'],
  ['#f2af8c', '#462d31'],
  ['#575383', '#faf7ff'],
  ['#8cc8b1', '#153831'],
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
      colors: tones[index % tones.length] ?? tones[0],
    }
    start += sweep
    return sector
  })
}
