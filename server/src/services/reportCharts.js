import path from 'path'
import { fileURLToPath } from 'url'
import { Resvg } from '@resvg/resvg-js'

// Static charts for the monthly report email. Email clients strip SVG and
// scripts, so each chart is drawn as SVG and rasterised to PNG here, then
// embedded inline (cid:) by the caller. Fonts are bundled so text renders
// the same on a bare Linux server with no system fonts.
//
// Visual specs follow the dataviz palette the web dashboard uses
// (client/src/lib/colors.js): light chart surface, hairline grid, bars
// capped at 24px with a 4px rounded data-end and a square baseline.

const FONT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'assets', 'fonts')
const FONT_FILES = [path.join(FONT_DIR, 'Roboto_400Regular.ttf'), path.join(FONT_DIR, 'Roboto_700Bold.ttf')]

export const INK = {
  surface: '#fcfcfb',
  primary: '#0b0b0b',
  secondary: '#52514e',
  muted: '#898781',
  grid: '#e1e0d9',
  baseline: '#c3c2b7',
}

// Width in CSS pixels; PNGs render at 2x so they stay crisp on phones.
export const CHART_WIDTH = 600
const SCALE = 2
const FONT = 'font-family="Roboto" font-size="12"'

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function truncate(text, max) {
  const s = String(text ?? '')
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

// Round axis maximum and tick step so ticks land on clean numbers.
function niceScale(maxValue, targetTicks = 4) {
  if (maxValue <= 0) return { max: 4, step: 1 }
  const rough = maxValue / targetTicks
  const magnitude = 10 ** Math.floor(Math.log10(rough))
  const step = [1, 2, 5, 10].map((m) => m * magnitude).find((s) => s >= rough)
  const integerStep = Math.max(1, Math.round(step))
  return { max: Math.ceil(maxValue / integerStep) * integerStep, step: integerStep }
}

// Bar growing right from x, rounded only at its data end.
function hBarPath(x, y, w, h) {
  const r = Math.min(4, w, h / 2)
  return `M${x},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h - r} Q${x + w},${y + h} ${x + w - r},${y + h} H${x} Z`
}

// Column growing up from baseline y0, rounded only at its top.
function vBarPath(x, y0, w, h) {
  const r = Math.min(4, h, w / 2)
  const top = y0 - h
  return `M${x},${y0} V${top + r} Q${x},${top} ${x + r},${top} H${x + w - r} Q${x + w},${top} ${x + w},${top + r} V${y0} Z`
}

function svgDoc(height, body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${CHART_WIDTH}" height="${height}" viewBox="0 0 ${CHART_WIDTH} ${height}">
<rect width="100%" height="100%" fill="${INK.surface}"/>
${body}
</svg>`
}

export function renderPng(svg) {
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: CHART_WIDTH * SCALE },
    font: { fontFiles: FONT_FILES, loadSystemFonts: false, defaultFontFamily: 'Roboto' },
  })
  return resvg.render().asPng()
}

/**
 * Horizontal bars, one row per item, value at the tip. Every bar is labelled
 * because some categorical hues sit below 3:1 contrast on the surface.
 *
 * @param {{ label: string, value: number, color: string }[]} rows
 */
export function horizontalBarChart(rows, { labelWidth = 170 } = {}) {
  const rowHeight = 34
  const barHeight = 18
  const top = 12
  const valueRoom = 44
  const plotLeft = labelWidth + 12
  const plotWidth = CHART_WIDTH - plotLeft - valueRoom
  const height = top * 2 + Math.max(rows.length, 1) * rowHeight
  const max = Math.max(...rows.map((r) => r.value), 1)

  const body = rows
    .map((row, i) => {
      const y = top + i * rowHeight
      const barY = y + (rowHeight - barHeight) / 2
      const w = (row.value / max) * plotWidth
      const bar = row.value > 0 ? `<path d="${hBarPath(plotLeft, barY, w, barHeight)}" fill="${row.color}"/>` : ''
      return `<text x="${labelWidth}" y="${y + rowHeight / 2 + 4}" text-anchor="end" fill="${INK.secondary}" ${FONT}>${esc(truncate(row.label, 26))}</text>
${bar}
<text x="${plotLeft + w + 6}" y="${y + rowHeight / 2 + 4}" fill="${INK.primary}" ${FONT} font-weight="700">${row.value}</text>`
    })
    .join('\n')

  const baseline = `<line x1="${plotLeft}" y1="${top}" x2="${plotLeft}" y2="${height - top}" stroke="${INK.baseline}" stroke-width="1"/>`
  return svgDoc(height, `${baseline}\n${body}`)
}

/**
 * Vertical columns over time with a y-axis. `labelEvery` thins x labels for
 * long series (e.g. 31 days); `valueLabels` decides which columns get a value
 * on the cap — selective, never every column on a dense chart.
 *
 * @param {{ label: string, value: number, color: string }[]} columns
 */
export function columnChart(columns, { labelEvery = 1, valueLabels = () => true, height = 240 } = {}) {
  const left = 40
  const right = 12
  const top = 24
  const bottom = 30
  const plotWidth = CHART_WIDTH - left - right
  const plotHeight = height - top - bottom
  const y0 = top + plotHeight
  const { max, step } = niceScale(Math.max(...columns.map((c) => c.value), 0))
  const band = plotWidth / Math.max(columns.length, 1)
  const colWidth = Math.min(24, band * 0.7)

  const parts = []
  for (let v = 0; v <= max; v += step) {
    const y = y0 - (v / max) * plotHeight
    parts.push(
      `<line x1="${left}" y1="${y}" x2="${CHART_WIDTH - right}" y2="${y}" stroke="${v === 0 ? INK.baseline : INK.grid}" stroke-width="1"/>`,
      `<text x="${left - 8}" y="${y + 4}" text-anchor="end" fill="${INK.muted}" ${FONT}>${v}</text>`,
    )
  }

  columns.forEach((col, i) => {
    const x = left + i * band + (band - colWidth) / 2
    const h = (col.value / max) * plotHeight
    if (h > 0) parts.push(`<path d="${vBarPath(x, y0, colWidth, h)}" fill="${col.color}"/>`)
    if (col.value > 0 && valueLabels(col, i)) {
      parts.push(`<text x="${x + colWidth / 2}" y="${y0 - h - 6}" text-anchor="middle" fill="${INK.primary}" ${FONT} font-weight="700">${col.value}</text>`)
    }
    if (i % labelEvery === 0 || i === columns.length - 1) {
      parts.push(`<text x="${x + colWidth / 2}" y="${y0 + 18}" text-anchor="middle" fill="${INK.muted}" ${FONT}>${esc(col.label)}</text>`)
    }
  })

  return svgDoc(height, parts.join('\n'))
}
