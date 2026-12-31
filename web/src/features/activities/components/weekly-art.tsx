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
import { useId } from 'react'

import corner from '@/assets/elaina/corner.svg'
import elainaNight from '@/assets/elaina/elaina-night.webp'
import elaina from '@/assets/elaina/elaina.webp'
import mark from '@/assets/elaina/mark.svg'
import paper from '@/assets/elaina/paper.webp'
import plane from '@/assets/weekly-plane.svg'

import type { posterThemes } from '../weekly-palette'

interface ArtProps {
  anime: boolean
  dark: boolean
  mobile: boolean
  colors: typeof posterThemes.light
}

// The scene is drawn at the same coordinates in the live SVG and in the PNG.
export function WeeklyArt({ anime, dark, mobile, colors }: ArtProps) {
  const id = useId()
  const width = mobile ? 360 : 720
  const height = mobile ? 376 : 396
  return (
    <g>
      <defs>
        <linearGradient id={`${id}-sky`} x2='90%' y2='60%'>
          <stop stopColor={colors.paper} />
          <stop offset='1' stopColor={colors.sky} />
        </linearGradient>
        <linearGradient id={`${id}-haze`} x2='0%' y2='100%'>
          <stop offset='0.59' stopColor={colors.paper} stopOpacity='0' />
          <stop offset='1' stopColor={colors.paper} />
        </linearGradient>
        <linearGradient id={`${id}-wash`}>
          <stop offset='0.12' stopColor={colors.paper} />
          <stop offset='0.32' stopColor={colors.paper} stopOpacity='.87' />
          <stop offset='0.63' stopColor={colors.paper} stopOpacity='0' />
        </linearGradient>
        <radialGradient id={`${id}-glow`}>
          <stop offset='0.25' stopColor={colors.paper} stopOpacity='.98' />
          <stop offset='1' stopColor={colors.paper} stopOpacity='0' />
        </radialGradient>
        <clipPath id={`${id}-frame`}>
          <rect width={width} height={height} rx={mobile ? 11 : 19} />
        </clipPath>
      </defs>
      <g clipPath={`url(#${id}-frame)`}>
        <rect width={width} height={height} fill={colors.paper} />
        <g transform={mobile ? 'scale(.5)' : undefined}>
          {anime ? (
            <image
              href={dark ? elainaNight : elaina}
              x={-97}
              y={0}
              width={930}
              height={310}
              preserveAspectRatio='xMidYMid slice'
            />
          ) : (
            <>
              <rect width='720' height='396' fill={`url(#${id}-sky)`} />
              <g fill={colors.box} opacity={dark ? 0.36 : 0.67}>
                <ellipse cx='580' cy='273' rx='132' ry='68' />
                <ellipse cx='700' cy='235' rx='80' ry='82' />
                <ellipse cx='410' cy='231' rx='66' ry='38' />
              </g>
              <image href={plane} x='415' y='28' width='305' height='175' />
            </>
          )}
          <rect
            width='720'
            height={anime ? 310 : 396}
            fill={`url(#${id}-haze)`}
          />
          <rect width='720' height='320' fill={`url(#${id}-wash)`} />
          {anime && mobile && (
            <ellipse
              cx='340'
              cy='48'
              rx='178'
              ry='50'
              fill={`url(#${id}-glow)`}
            />
          )}
          {anime && (
            <ellipse
              cx={mobile ? 299 : 266}
              cy='171'
              rx={mobile ? 222 : 209}
              ry='116'
              fill={`url(#${id}-glow)`}
            />
          )}
        </g>
      </g>
      <rect
        x='.5'
        y='.5'
        width={width - 1}
        height={height - 1}
        rx={mobile ? 11 : 19}
        fill='none'
        stroke={colors.edge}
      />
      <rect
        x={mobile ? 3 : 6}
        y={mobile ? 3 : 6}
        width={width - (mobile ? 6 : 12)}
        height={height - (mobile ? 6 : 12)}
        rx={mobile ? 9 : 13}
        fill='none'
        stroke={colors.edge}
        opacity='.65'
      />
      {anime &&
        [
          [1, 1],
          [-1, 1],
          [1, -1],
          [-1, -1],
        ].map(([x, y]) => (
          <image
            key={`${x}-${y}`}
            href={corner}
            x='3'
            y='3'
            width='67'
            height='42'
            transform={`translate(${x < 0 ? width : 0} ${y < 0 ? height : 0}) scale(${x * (mobile ? 0.5 : 1)} ${y * (mobile ? 0.5 : 1)})`}
          />
        ))}
      <g
        transform={mobile ? 'translate(17 13) scale(.62)' : 'translate(38 29)'}
      >
        {anime ? (
          <svg width='46' height='42' viewBox='0 0 46 42' overflow='hidden'>
            <image
              href={paper}
              width='92'
              height='84'
              preserveAspectRatio='none'
            />
          </svg>
        ) : (
          <image href='/logo.png' x='2' y='6' width='26' height='26' />
        )}
        <text x={anime ? 53 : 40} y='28' fontSize='26' fontWeight='bold'>
          NikoAPI
        </text>
        {anime ? (
          <image href={mark} x='168' y='12' width='42' height='11' />
        ) : (
          <path d='M151 8V28' stroke={colors.edge} strokeWidth='1.5' />
        )}
      </g>
    </g>
  )
}
