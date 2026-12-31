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
import Claude from '@lobehub/icons/es/Claude/components/Mono'
import Gemini from '@lobehub/icons/es/Gemini/components/Mono'
import OpenAI from '@lobehub/icons/es/OpenAI/components/Mono'
import {
  Box,
  CalendarDays,
  QrCode,
  TrendingDown,
  TrendingUp,
} from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { useLayoutEffect, useRef, type ReactNode, type Ref } from 'react'
import { useTranslation } from 'react-i18next'

import mark from '@/assets/elaina/mark.svg'
import { useThemeCustomization } from '@/context/theme-customization-provider'
import { useTheme } from '@/context/theme-provider'
import { useMediaQuery } from '@/hooks/use-media-query'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { apiKeyGroupCategory } from '@/lib/group-pricing'

import type { WeeklyReport } from '../api'
import { posterThemes } from '../weekly-palette'
import {
  formatWeeklyTokens,
  weeklyDateRange,
  weeklySlogan,
} from '../weekly-report'
import { WeeklyArt } from './weekly-art'

const icons = { GPT: OpenAI, Claude, Gemini, 'Chinese models and others': Box }

// SVG text has no wrapping. Measure the natural width of the localized line
// and constrain it to its own column, including on the exported image.
function PosterLine({
  x,
  y,
  width,
  children,
  center = false,
}: {
  x: number
  y: number
  width: number
  children: ReactNode
  center?: boolean
}) {
  const content = useRef<SVGGElement>(null)
  useLayoutEffect(() => {
    const group = content.current
    if (!group?.getBBox) return
    const box = group.getBBox()
    const scale = Math.min(1, width / Math.max(1, box.width))
    const offset =
      (center ? (width - box.width * scale) / 2 : 0) - box.x * scale
    group.setAttribute('transform', `translate(${offset} 0) scale(${scale})`)
  }, [children, width, center])
  return (
    <g transform={`translate(${x} ${y})`}>
      <g ref={content}>{children}</g>
    </g>
  )
}

interface WeeklyPosterProps {
  ref?: Ref<SVGSVGElement>
  report: WeeklyReport
  link?: string
  slogan?: string
}

export function WeeklyPoster({ ref, report, link, slogan }: WeeklyPosterProps) {
  const { t, i18n } = useTranslation()
  const language = i18n.resolvedLanguage || i18n.language
  const locale = toIntlLocale(language)
  const anime = useThemeCustomization().customization.style === 'anime'
  const dark = useTheme().resolvedTheme === 'dark'
  const mobile = useMediaQuery('(max-width: 600px)')
  const standard = dark ? posterThemes.dark : posterThemes.light
  const journal = dark ? posterThemes.elainaDark : posterThemes.elainaLight
  const palette = anime ? journal : standard
  const digits = anime
    ? 'Georgia, "Times New Roman", serif'
    : '"Segoe UI", Arial, sans-serif'
  const calls = formatNumber(report.calls, locale)
  const tokens = formatWeeklyTokens(report.tokens, language)
  const dates = weeklyDateRange(report.start_time, report.end_time, language)
  const [callStart, callEnd] = t('{{calls}} calls this week!', {
    calls: '|',
  }).split('|')
  const [tokenStart, tokenEnd] = t('{{tokens}} tokens processed', {
    tokens: '|',
  }).split('|')
  const [headline, emphasis] = weeklySlogan(slogan).split('\n')
  const splitSlogan =
    mobile ||
    (emphasis &&
      `${headline}${emphasis}`.replaceAll(/[^\p{ASCII}]/gu, 'xx').length > 46)
  const saved = report.savings_percent
  const higher = saved != null && saved < 0
  const Icon = icons[apiKeyGroupCategory(report.model)]
  const Trend = higher ? TrendingUp : TrendingDown
  const model = report.model || '—'
  const group = report.group || '—'
  const rate = report.ratio == null ? '' : `${report.ratio}×`
  const qrSize = mobile ? 118 : 110
  const top = mobile ? 155 : 237
  const cardLeft = mobile ? 14 : 33
  const cardWidth = mobile ? 332 : 516
  const first = mobile ? 112 : 191
  const second = mobile ? 247 : 387
  const pad = mobile ? 7 : 16
  // Long model IDs or group names need the full row instead of shrinking
  // into a narrow column. Count double-width labels in both layouts.
  const stacked =
    model.replaceAll(/[^\p{ASCII}]/gu, 'xx').length > 13 ||
    group.replaceAll(/[^\p{ASCII}]/gu, 'xx').length + rate.length > 17
  const panelHeight = (mobile ? 59 : 84) + (stacked ? 8 : 0)
  const valueX = mobile ? 123 : 210
  const yPositions = mobile ? [18, 36, 55] : [25, 51, 78]
  const labelY = mobile ? 22 : 32
  const row = mobile ? 41 : 64
  const columns = [cardLeft, first, second, cardLeft + cardWidth]
  const slots = columns.slice(0, 3).map((x, i) => {
    const left = stacked ? valueX : x + pad
    const right = stacked ? cardLeft + cardWidth - pad : columns[i + 1] - pad
    return {
      x: left,
      y: stacked ? yPositions[i] : row,
      width: right - left,
      center: mobile && !stacked,
    }
  })
  const [modelSlot, groupSlot, savingSlot] = slots
  const groupWidth = groupSlot.width
  const rateWidth = rate
    ? Math.min(
        groupWidth * 0.52,
        (mobile ? 7.2 : 10) * rate.length + (mobile ? 6 : 9)
      )
    : 0
  const savingLabel = higher ? t('Above list price') : t('Saved vs. list')
  const saving =
    saved == null ? '—' : `${formatNumber(Math.abs(saved), locale)}%`
  const description = [
    t('Weekly report'),
    dates,
    callStart + calls + callEnd,
    tokenStart + tokens + tokenEnd,
    model,
    group,
    rate,
    savingLabel,
    saving,
    headline,
    emphasis,
    t('Scan to join'),
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <svg
      ref={ref}
      role='img'
      aria-label={description}
      className='block h-auto w-full'
      viewBox={mobile ? '0 0 360 376' : '0 0 720 396'}
      fill={palette.ink}
      color={palette.ink}
      fontFamily={
        anime
          ? '"Noto Serif SC", "Songti SC", SimSun, serif'
          : '"Segoe UI", "Microsoft YaHei", sans-serif'
      }
      fontWeight='bold'
    >
      <title>{description}</title>
      <WeeklyArt anime={anime} dark={dark} mobile={mobile} colors={palette} />
      <g
        transform={mobile ? 'translate(17 13) scale(.62)' : 'translate(38 29)'}
      >
        <PosterLine x={anime ? 220 : 168} y={26} width={anime ? 145 : 195}>
          <text fontSize='19'>{t('Weekly report')}</text>
        </PosterLine>
      </g>
      <g
        transform={mobile ? 'translate(20 46) scale(.67)' : 'translate(39 78)'}
        color={palette.muted}
      >
        <CalendarDays size={16} strokeWidth={1.9} />
        <PosterLine x={22} y={13} width={mobile ? 229 : 323}>
          <text
            fontSize='16'
            fontWeight='500'
            fill={palette.muted}
            fontFamily='"Segoe UI",sans-serif'
          >
            {dates}
          </text>
        </PosterLine>
      </g>
      <PosterLine
        x={mobile ? 18 : 38}
        y={mobile ? 102 : 158}
        width={mobile ? 207 : 379}
      >
        <text fontSize={mobile ? 14 : 26} xmlSpace='preserve'>
          {callStart}
          <tspan
            fontSize={mobile ? 32 : 58}
            fontFamily={digits}
            fill={palette.accent}
          >
            {' '}
            {calls}{' '}
          </tspan>
          {callEnd}
        </text>
      </PosterLine>
      <PosterLine
        x={mobile ? 18 : 38}
        y={mobile ? 134 : 209}
        width={mobile ? 201 : 370}
      >
        <text fontSize={mobile ? 14 : 21} xmlSpace='preserve'>
          {tokenStart}
          <tspan
            fontSize={mobile ? 21 : 31}
            fontFamily={digits}
            fill={palette.tokens}
          >
            {' '}
            {tokens}{' '}
          </tspan>
          {tokenEnd}
        </text>
      </PosterLine>

      <g transform={`translate(0 ${top})`}>
        <rect
          x={cardLeft}
          width={cardWidth}
          height={panelHeight}
          rx={mobile ? 6 : 12}
          fill={palette.box}
          fillOpacity='.93'
          stroke={palette.edge}
        />
        {anime && (
          <rect
            x={cardLeft + 3}
            y='3'
            width={cardWidth - 6}
            height={panelHeight - 6}
            rx={mobile ? 4 : 9}
            fill='none'
            stroke={palette.edge}
            opacity='.5'
          />
        )}
        {!stacked &&
          [first, second].map((x) => (
            <path
              key={x}
              d={`M ${x} ${mobile ? 14 : 21} v ${mobile ? 31 : 42}`}
              stroke={palette.edge}
              opacity='.7'
            />
          ))}
        <g fill={palette.muted} fontSize={mobile ? 11 : 16} fontWeight='600'>
          {[t('Most used model'), t('Group used'), savingLabel].map(
            (label, i) => (
              <PosterLine
                key={label}
                x={stacked ? cardLeft + pad : slots[i].x}
                y={stacked ? slots[i].y : labelY}
                width={stacked ? valueX - cardLeft - 2 * pad : slots[i].width}
                center={slots[i].center}
              >
                <text>{label}</text>
              </PosterLine>
            )
          )}
        </g>
        <g
          fontFamily='"Segoe UI","Microsoft YaHei",sans-serif'
          fontSize={mobile ? 14 : 21}
        >
          <PosterLine {...modelSlot}>
            {report.model && (
              <g transform={mobile ? 'translate(0 -12)' : 'translate(0 -18)'}>
                <Icon size={mobile ? 14 : 22} />
              </g>
            )}
            <text x={mobile ? 18 : 29}>{model}</text>
          </PosterLine>
          <PosterLine
            {...groupSlot}
            width={groupWidth - rateWidth - (rate ? 5 : 0)}
          >
            <text>{group}</text>
          </PosterLine>
          {rate && (
            <g
              transform={`translate(${groupSlot.x + groupWidth - rateWidth} ${groupSlot.y})`}
            >
              <rect
                width={rateWidth}
                height={mobile ? 17 : 24}
                y={mobile ? -13 : -18}
                rx={mobile ? 4 : 6}
                fill={palette.tag}
              />
              <PosterLine
                x={3}
                y={mobile ? -0.5 : 0}
                width={rateWidth - 6}
                center
              >
                <text fill={palette.accent} fontSize={mobile ? 11 : 16}>
                  {rate}
                </text>
              </PosterLine>
            </g>
          )}
        </g>
        <g
          fill={higher ? palette.accent : palette.saving}
          color={higher ? palette.accent : palette.saving}
        >
          <PosterLine {...savingSlot}>
            {saved != null && (
              <g transform={mobile ? 'translate(0 -12)' : 'translate(0 -20)'}>
                <Trend size={mobile ? 14 : 24} strokeWidth={2.4} />
              </g>
            )}
            <text
              x={mobile ? 18 : 31}
              fontSize={mobile ? 17 : 27}
              fontFamily={digits}
            >
              {saving}
            </text>
          </PosterLine>
        </g>
      </g>
      {splitSlogan ? (
        <g transform={mobile ? 'translate(17 296)' : 'translate(100 362)'}>
          <PosterLine
            x={0}
            y={emphasis ? -14 : 0}
            width={mobile ? 188 : 383}
            center
          >
            <text fill={palette.name} fontSize='18'>
              {headline}
            </text>
          </PosterLine>
          {emphasis && (
            <PosterLine
              x={0}
              y={mobile ? 16 : 11}
              width={mobile ? 188 : 383}
              center
            >
              <text
                fill={palette.accent}
                fontSize={mobile ? 23 : 20}
                fontFamily={digits}
              >
                {emphasis}
              </text>
            </PosterLine>
          )}
        </g>
      ) : (
        <PosterLine x={100} y={364} width={383} center>
          <text fontSize='21' fill={palette.name}>
            {headline}
            {emphasis && (
              <tspan
                fontSize='25'
                fill={palette.accent}
                fontFamily={digits}
                dx='8'
              >
                {emphasis}
              </tspan>
            )}
          </text>
        </PosterLine>
      )}
      {(mobile
        ? [
            [72, 234],
            [72, 334],
          ]
        : [
            [35, 351],
            [483, 351],
          ]
      ).map(([x, y]) =>
        anime ? (
          <image
            key={x + y}
            x={x}
            y={y}
            width={mobile ? 78 : 66}
            height='11'
            href={mark}
          />
        ) : (
          <g
            key={x + y}
            transform={`translate(${x} ${y + 6})`}
            fill={palette.edge}
          >
            <path d='M0 0H65' stroke={palette.edge} />
            <path d='M33 -5L38 0 33 5 28 0Z' />
          </g>
        )
      )}
      <g transform={mobile ? 'translate(217 225)' : 'translate(575 224)'}>
        <rect
          width={qrSize + 4}
          height={qrSize + 4}
          fill='#fff'
          stroke={palette.edge}
          rx={mobile ? 6 : 10}
        />
        <g transform='translate(2 2)'>
          {link ? (
            <QRCodeSVG
              value={link}
              size={qrSize}
              level='M'
              marginSize={4}
              bgColor='transparent'
              fgColor='#141931'
            />
          ) : (
            <QrCode
              x={12}
              y={12}
              size={qrSize - 24}
              color='#141931'
              aria-hidden='true'
            />
          )}
        </g>
        <PosterLine
          x={-5}
          y={qrSize + (mobile ? 21 : 27)}
          width={qrSize + 14}
          center
        >
          <text fontSize={mobile ? 12 : 15}>{t('Scan to join')}</text>
        </PosterLine>
      </g>
    </svg>
  )
}
