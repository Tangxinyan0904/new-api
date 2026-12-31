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
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'

import { activityDateTime } from './schedule'

export const defaultWeeklySlogan = '稳定！高速！便宜！\nnikoapi.xyz'

export function weeklySlogan(value = '') {
  return value.replaceAll(/\r\n?/g, '\n').trim() || defaultWeeklySlogan
}

export function formatWeeklyTokens(tokens: number, language: string) {
  const locale = toIntlLocale(language)
  const chinese = locale?.startsWith('zh')
  const traditional = locale === 'zh-TW'
  let unit = ''
  let divisor = 1
  if (chinese && tokens >= 100_000_000) {
    unit = traditional ? ' 億' : ' 亿'
    divisor = 100_000_000
  } else if (chinese && tokens >= 10_000) {
    unit = traditional ? ' 萬' : ' 万'
    divisor = 10_000
  } else if (!chinese && tokens >= 1000) {
    const magnitude = Math.min(4, Math.floor(Math.log10(tokens) / 3))
    unit = ['', 'K', 'M', 'B', 'T'][magnitude]
    divisor = 1000 ** magnitude
  }
  return formatNumber(tokens / divisor, locale) + unit
}

export function weeklyDateRange(start: number, end: number, language: string) {
  const locale = toIntlLocale(language)
  if (locale?.startsWith('zh')) {
    const date = (seconds: number) =>
      activityDateTime(seconds).slice(0, 10).replaceAll('-', '.')
    return `${date(start)} – ${date(end)}`
  }
  const formatter = new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'Asia/Shanghai',
  })
  return `${formatter.format(start * 1000)} – ${formatter.format(end * 1000)}`
}

// Export only the poster. SVG images loaded as canvas sources cannot reference
// external files, so embed its local illustrations in a detached copy.
async function embeddedAsset(href: string): Promise<string> {
  if (href.startsWith('data:image/')) return href
  const url = new URL(href, document.baseURI)
  if (url.origin !== window.location.origin) {
    throw new Error('External poster asset')
  }
  const response = await fetch(url, {
    credentials: 'omit',
    mode: 'same-origin',
  })
  if (!response.ok) throw new Error('Unavailable poster asset')
  const blob = await response.blob()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.addEventListener('load', () => resolve(String(reader.result)))
    reader.addEventListener('error', () => reject(reader.error))
    reader.readAsDataURL(blob)
  })
}

export async function weeklyPNG(source: SVGSVGElement): Promise<Blob> {
  const svg = source.cloneNode(true) as SVGSVGElement
  const { width, height } = source.viewBox.baseVal
  const scale = width <= 360 ? 4 : 2
  const canvas = document.createElement('canvas')
  canvas.width = width * scale
  canvas.height = height * scale
  svg.setAttribute('width', String(canvas.width))
  svg.setAttribute('height', String(canvas.height))
  svg.removeAttribute('class')
  const assets = new Map<string, Promise<string>>()
  await Promise.all(
    Array.from(svg.querySelectorAll('image'), async (image) => {
      const href = image.getAttribute('href') || ''
      const data = assets.get(href) ?? embeddedAsset(href)
      assets.set(href, data)
      image.setAttribute('href', await data)
    })
  )
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Canvas unavailable')
  const doc = new XMLSerializer().serializeToString(svg)
  const src = URL.createObjectURL(
    new Blob([doc], { type: 'image/svg+xml;charset=utf-8' })
  )
  try {
    const image = new Image()
    image.src = src
    await image.decode()
    context.drawImage(image, 0, 0)
  } finally {
    URL.revokeObjectURL(src)
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) =>
        blob ? resolve(blob) : reject(new Error('PNG encoding failed')),
      'image/png'
    )
  })
}

export function downloadWeeklyPNG(blob: Blob, start: number) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `NikoAPI-${new Date((start + 8 * 3600) * 1000).toISOString().slice(0, 10)}.png`
  a.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
}
