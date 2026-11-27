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
import { Gift } from 'lucide-react'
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
  const transition = props.reducedMotion
    ? 'none'
    : 'transform 2100ms cubic-bezier(.17,.72,.12,1)'
  return (
    <div className='relative mx-auto aspect-square w-full max-w-64 sm:max-w-72 lg:max-w-80'>
      <svg
        role='img'
        aria-label={t('Prize wheel')}
        viewBox='-2 -9 324 332'
        className='size-full overflow-visible drop-shadow-[0_5px_0_rgba(97,83,124,0.10)]'
      >
        <circle
          cx='160'
          cy='160'
          r='157'
          strokeWidth='2.5'
          className='fill-card stroke-[#efb9cb] dark:stroke-[#675268]'
        />
        <circle
          cx='160'
          cy='160'
          r='151'
          fill='none'
          className='stroke-[#b8cde8] dark:stroke-[#69718d]'
          strokeWidth='3.5'
          pathLength='24'
          strokeDasharray='0.01 0.99'
          strokeLinecap='round'
        />
        <g
          style={{
            transformOrigin: '160px 160px',
            transform: `rotate(${props.rotation}deg)`,
            transition,
          }}
        >
          {props.sectors.map((sector) => {
            const a = point(sector.start, 144)
            const b = point(sector.start + sector.sweep, 144)
            const amount = formatPricingAmount(sector.amount_usd)
            const fontSize = amount.length > 9 ? 12 : 15
            // Keep upright labels inside the rim and away from adjacent awards
            // at every rotation. The legend also lists the narrowest slices.
            const halfLabel =
              Math.hypot(amount.length * fontSize * 0.65, fontSize) / 2 + 3
            const radius = Math.min(99, 141 - halfLabel)
            const [x, y] = point(sector.center, radius)
            const labelFits =
              radius - halfLabel > 27 &&
              radius * Math.sin((Math.min(180, sector.sweep) * Math.PI) / 360) >
                halfLabel
            return (
              <g key={sector.start}>
                {props.sectors.length === 1 ? (
                  <circle cx='160' cy='160' r='144' fill={sector.fill} />
                ) : (
                  <path
                    d={`M160 160 L${a[0]} ${a[1]} A144 144 0 ${sector.sweep > 180 ? 1 : 0} 1 ${b[0]} ${b[1]} Z`}
                    fill={sector.fill}
                    className='stroke-card'
                    strokeWidth='2'
                  />
                )}
                {labelFits && (
                  <text
                    x={x}
                    y={y}
                    textAnchor='middle'
                    dominantBaseline='central'
                    style={{
                      transformOrigin: `${x}px ${y}px`,
                      transform: `rotate(${-props.rotation}deg)`,
                      transition,
                    }}
                    className='fill-[#2c3e50] font-bold tabular-nums dark:fill-[#f1f5f9]'
                    fontSize={fontSize}
                  >
                    {amount}
                  </text>
                )}
              </g>
            )
          })}
        </g>
        <circle cx='160' cy='162' r='26' fill='#564165' opacity='.12' />
        <circle
          cx='160'
          cy='160'
          r='25'
          className='fill-card stroke-[#f6c4d6] dark:stroke-[#675268]'
          strokeWidth='2'
        />
        <Gift
          x='148'
          y='148'
          width='24'
          height='24'
          className='text-[#bd4f79] dark:text-[#f6aaca]'
          strokeWidth='1.8'
        />
        <path
          d='M160 -6 C166 -6 170 -2 169 4 Q168 11 161 23 Q160 25 159 23 Q152 11 151 4 C150 -2 154 -6 160 -6Z'
          className='stroke-card fill-[#f884aa] dark:fill-[#e795b3]'
          strokeWidth='2.5'
        />
        <circle cx='160' cy='2' r='2.5' fill='white' />
      </svg>
    </div>
  )
}
