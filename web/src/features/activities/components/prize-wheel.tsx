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
import { Sparkle } from 'lucide-react'
import { useId } from 'react'
import { useTranslation } from 'react-i18next'

import { formatPricingAmount } from '@/features/model-pricing/currency'

import type { wheelSectors } from '../wheel-sectors'

function point(angle: number, radius: number) {
  const radians = ((angle - 90) * Math.PI) / 180
  return [160 + radius * Math.cos(radians), 160 + radius * Math.sin(radians)]
}

export function PrizeWheel(props: {
  sectors: ReturnType<typeof wheelSectors>
  rotation: number
  reducedMotion: boolean
}) {
  const { t } = useTranslation()
  const gradient = useId()
  return (
    <div className='relative mx-auto aspect-square w-full max-w-[22rem]'>
      <svg
        role='img'
        aria-label={t('Prize wheel')}
        viewBox='0 0 320 320'
        className='size-full overflow-visible drop-shadow-xl'
      >
        <defs>
          <linearGradient id={gradient} x2='0.7' y2='1'>
            <stop stopColor='#ffedb8' />
            <stop offset='0.45' stopColor='#c4934c' />
            <stop offset='0.74' stopColor='#f5d592' />
            <stop offset='1' stopColor='#ab7334' />
          </linearGradient>
        </defs>
        <circle cx='160' cy='160' r='157' fill={`url(#${gradient})`} />
        <circle cx='160' cy='160' r='151' fill='#1d333c' />
        <circle
          cx='160'
          cy='160'
          r='154'
          fill='none'
          stroke='#fff0c0'
          strokeWidth='1.8'
          strokeDasharray='1.6 12'
          strokeLinecap='round'
        />
        <g
          style={{
            transformOrigin: '160px 160px',
            transform: `rotate(${props.rotation}deg)`,
            transition: props.reducedMotion
              ? 'none'
              : 'transform 2100ms cubic-bezier(.17,.72,.12,1)',
          }}
        >
          {props.sectors.map((sector) => {
            const a = point(sector.start, 147)
            const b = point(sector.start + sector.sweep, 147)
            const [x, y] = point(sector.center, 100)
            const amount = formatPricingAmount(sector.amount_usd)
            // Narrow wedges remain visible; the legend contains every full amount.
            const labelFits =
              (100 * sector.sweep * Math.PI) / 180 > amount.length * 8 + 8
            const flip = sector.center > 90 && sector.center < 270
            return (
              <g key={sector.start}>
                {props.sectors.length === 1 ? (
                  <circle cx='160' cy='160' r='147' fill={sector.colors[0]} />
                ) : (
                  <path
                    d={`M160 160 L${a[0]} ${a[1]} A147 147 0 ${sector.sweep > 180 ? 1 : 0} 1 ${b[0]} ${b[1]} Z`}
                    fill={sector.colors[0]}
                    stroke='#1d333c'
                    strokeWidth='0.65'
                  />
                )}
                {labelFits && (
                  <text
                    x={x}
                    y={y}
                    textAnchor='middle'
                    dominantBaseline='central'
                    transform={`rotate(${sector.center + (flip ? 180 : 0)} ${x} ${y})`}
                    fill={sector.colors[1]}
                    fontSize='16'
                    fontWeight='700'
                  >
                    {amount}
                  </text>
                )}
              </g>
            )
          })}
        </g>
        <circle
          cx='160'
          cy='160'
          r='27'
          fill='#213b46'
          stroke={`url(#${gradient})`}
          strokeWidth='5'
        />
        <Sparkle
          x='146'
          y='146'
          width='28'
          height='28'
          fill='#f7dfab'
          stroke='#f7dfab'
          strokeWidth='1'
        />
        <path
          d='M151 2 Q160 -4 169 2 L162 23 Q160 28 158 23 Z'
          fill='#ffedb8'
          stroke='#72582f'
          strokeWidth='2'
        />
      </svg>
    </div>
  )
}
