import type { Config, State } from '../domain.ts'
import type { Sample } from './runtime.ts'
import { faxReceiver, faxWidth, integrator, lineOffset, nearPeak } from './instruments.ts'
import { btn, range } from './receiver.ts'
import { frameCanvas, line, orange, steel, ivory } from './spectrum.ts'
import { clamp, fmt, mhz } from './model.ts'

type Point = { at: number; offset: number | null; snr: number | null }

const experiment = (c: Config) => {
  if (c.mode === 'USB' && c.hz === 8680100) return 'fax'
  if (c.mode === 'NFM' && c.hz === 145800000) return 'orbit'
  if (c.mode === 'USB' && c.hz === 1420405752) return 'line'
  return null
}
const operations = {
  fax: ['Weather fax', '120 LPM', 'Export PNG'],
  orbit: ['Carrier drift', '±15 kHz', 'Export CSV'],
  line: ['Hydrogen line', 'Linear average', 'Export CSV']
} as const

function axes(
  c: CanvasRenderingContext2D,
  w: number,
  h: number,
  lo: number,
  hi: number,
  xLabel: (x: number) => string,
  yUnit: string
) {
  const left = 72,
    right = w - 45,
    top = 45,
    bottom = h - 58
  const px = (x: number) => left + (right - left) * x
  const py = (y: number) => bottom - ((bottom - top) * (y - lo)) / (hi - lo)
  c.fillStyle = '#10171e'
  c.fillRect(0, 0, w, h)
  c.fillStyle = steel
  c.textBaseline = 'middle'
  c.font = '12px Code'
  c.textAlign = 'right'
  for (let i = 0; i <= 6; i++) {
    const y = lo + ((hi - lo) * i) / 6
    line(c, left, py(y), right, py(y), '#30404d')
    c.fillText(y.toFixed(1), left - 12, py(y))
  }
  c.fillText(yUnit, left - 12, top - 24)
  c.textAlign = 'center'
  const ticks = w > 850 ? 8 : 4
  for (let i = 0; i <= ticks; i++) {
    const x = i / ticks
    line(c, px(x), top, px(x), bottom, '#30404d')
    c.fillText(xLabel(x), px(x), bottom + 26)
  }
  return { px, py }
}
function drift(canvas: HTMLCanvasElement, points: Point[], now: number) {
  const [c, w, h] = frameCanvas(canvas)
  const { px, py } = axes(
    c,
    w,
    h,
    -15,
    15,
    (x) => (x === 1 ? 'now' : '−' + Math.round((1 - x) * 600) + 's'),
    'kHz'
  )
  line(c, px(0), py(0), px(1), py(0), '#a7b4bc70')
  let previous
  for (const p of points) {
    if (p.at < now - 600000 || p.offset === null) {
      previous = undefined
      continue
    }
    const x = px(1 - (now - p.at) / 600000),
      y = py(p.offset / 1000)
    if (previous && p.at - previous.at < 1300) line(c, previous.x, previous.y, x, y, orange, 1.8)
    c.fillStyle = ivory
    c.fillRect(x - 1.4, y - 1.4, 2.8, 2.8)
    previous = { x, y, at: p.at }
  }
}
function spectrumChart(
  canvas: HTMLCanvasElement,
  values: Float64Array | null,
  center: number,
  rate: number,
  comparison: boolean
) {
  const [c, w, h] = frameCanvas(canvas)
  const lo = values ? Math.floor(Math.min(...values)) - 1 : -120
  const hi = values ? Math.ceil(Math.max(...values)) + 1 : 0
  const { px, py } = axes(
    c,
    w,
    h,
    lo,
    hi,
    (x) => fmt(center + (x - 0.5) * rate),
    comparison ? 'Δ dB' : 'dBFS'
  )
  line(c, px(0.5), py(lo), px(0.5), py(hi), orange)
  c.fillStyle = orange
  c.fillText('H I  /  ' + mhz(center) + ' MHz', px(0.5), 20)
  if (!values) return
  c.beginPath()
  for (let i = 0; i < values.length; i++) c.lineTo(px(i / values.length), py(values[i]!))
  c.strokeStyle = ivory
  c.lineWidth = 1.1
  c.stroke()
  c.lineTo(px(1), py(lo))
  c.lineTo(px(0), py(lo))
  c.fillStyle = '#61809c42'
  c.fill()
}
function paintFax(
  canvas: HTMLCanvasElement,
  fax: ReturnType<typeof faxReceiver>,
  phase: number,
  slant: number,
  from = 0
) {
  const c = canvas.getContext('2d')!
  const height = fax.rows.length - from
  if (height < 1) return
  const img = c.createImageData(faxWidth, height)
  for (let i = 0; i < height; i++) {
    const y = i + from,
      src = fax.rows[y]!
    const offset = lineOffset(phase, slant, fax.total - fax.rows.length + y)
    for (let x = 0; x < faxWidth; x++) {
      const p = (i * faxWidth + x) * 4
      img.data[p] = img.data[p + 1] = img.data[p + 2] = src[(x + offset) % faxWidth]!
      img.data[p + 3] = 255
    }
  }
  c.putImageData(img, 0, from)
}
export function fieldDesk(afterDownload: (release: () => void) => void) {
  function save(blob: Blob | null, extension: 'csv' | 'png') {
    if (!blob) return
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.download =
      'bandshift-' + new Date().toISOString().slice(0, 19).replaceAll(':', '-') + '.' + extension
    a.href = url
    a.click()
    afterDownload(() => URL.revokeObjectURL(url))
  }

  const average = integrator(2048)
  let fax = faxReceiver(),
    phase = 0,
    slant = 0,
    reference: Float64Array | null = null,
    points: Point[] = [],
    active: ReturnType<typeof experiment> = null,
    rate = 2400000,
    center = 0,
    key: string | undefined
  function reset() {
    average.clear()
    reference = null
    fax = faxReceiver()
    points = []
    phase = slant = 0
  }
  return {
    get active() {
      return active
    },
    configure(s: State) {
      const next = s.running ? experiment(s.config) : null
      const signature = JSON.stringify(s.config)
      if (next !== active || key !== signature) reset()
      key = signature
      active = next
      center = s.config.hz
      rate = s.sources.find((src) => src.id === s.config.source)?.rate ?? 2400000
    },
    accept(message: Sample, now: number) {
      if (!active) return
      if (active === 'fax' && message.type === 'audio') fax.push(message.pcm)
      if (message.type !== 'spectrum') return
      if (active === 'line') average.add(message.bins)
      if (active === 'orbit' && (!points.length || now - points.at(-1)!.at >= 500)) {
        const peak = nearPeak(message.bins, rate)
        points.push({ at: now, offset: peak?.offset ?? null, snr: peak?.snr ?? null })
        while (points[0] && points[0].at < now - 600000) points.shift()
      }
    },
    panel() {
      if (!active) return ''
      const [name, units, label] = operations[active]
      const plotting =
        active === 'fax'
          ? '<div class="fax-chart"><div class="fax-frame"><canvas id="field" width="1000" height="2400" aria-label="Weather fax lines"></canvas></div></div>'
          : '<div class="field-chart"><canvas id="field" aria-label="' + name + '"></canvas></div>'
      const adjust =
        active === 'fax'
          ? range('phase', 'Phase', phase, 0, 999, 'px') +
            range('slant', 'Slant', slant, -2, 2, 'px/line', 0.01)
          : active === 'line'
            ? btn(
                'reference',
                '',
                reference ? 'Replace reference' : 'Set reference',
                'Save this average as a reference and begin a new series',
                'outlined'
              )
            : ''
      return `<article class="workspace instrument"><div class="bar">${btn('plates', '', icon('left', 16) + ' Lab', 'Return to experiments')}<h2>${name}</h2><small class="optional">${units}</small>
        <div class="spacer"></div>${btn('resetLab', '', icon('restore', 16) + ' Reset', '', 'outlined')}${btn('saveLab', '', icon('save', 16) + label, '', 'primary')}</div>
        ${plotting}<div class="field-controls">${adjust}<small id="feedback"></small></div></article>`
    },
    adjust(field: 'phase' | 'slant', value: number) {
      if (field === 'slant') slant = value
      if (field === 'phase') phase = value
    },
    reference() {
      if (!average.count) throw Error('Wait for at least one measurement.')
      reference = average.snapshot()
      average.clear()
    },
    reset,
    draw(canvas: HTMLCanvasElement, feedback: HTMLElement | null, now: number) {
      if (!active || !feedback) return
      if (active === 'fax') {
        const slot = canvas.closest<HTMLElement>('.fax-chart')!
        const follow = slot.scrollTop + slot.clientHeight >= slot.scrollHeight - 8
        const previous = Number(canvas.dataset.drawn) || 0
        const params = phase + '/' + slant
        const from =
          canvas.dataset.params !== params || previous > fax.total || fax.total > 2400 ? 0 : previous
        if (previous !== fax.total || canvas.dataset.params !== params) {
          paintFax(canvas, fax, phase, slant, from)
          canvas.dataset.drawn = String(fax.total)
          canvas.dataset.params = params
          slot.style.setProperty('--lines', String(fax.rows.length))
          if (follow) slot.scrollTop = slot.scrollHeight
        }
        feedback.textContent = fax.rows.length + ' lines'
      } else if (active === 'line') {
        spectrumChart(canvas, average.snapshot(reference), center, rate, !!reference)
        feedback.textContent =
          (reference ? 'Signal / reference · ' : 'Signal · ') + average.count + ' frames'
      } else {
        drift(canvas, points, now)
        const offset = points.at(-1)?.offset
        feedback.textContent =
          (offset == null ? 'No distinct peak' : Math.round(offset) + ' Hz offset') +
          ' · ' +
          Math.round(rate / 2048) +
          ' Hz per bin'
      }
    },
    export() {
      if (active === 'fax') {
        if (!fax.total) throw Error('No fax lines yet.')
        const canvas = document.createElement('canvas')
        canvas.width = faxWidth
        canvas.height = fax.rows.length
        paintFax(canvas, fax, phase, slant)
        canvas.toBlob((blob) => save(blob, 'png'), 'image/png')
        return
      }
      let data
      if (active === 'line') {
        const values = average.snapshot()
        if (!values) throw Error('No spectral measurements yet.')
        data = [
          'frequency_hz,mean_dbfs,reference_dbfs,delta_db',
          ...Array.from(values, (n, i) =>
            [
              center + (i / values.length - 0.5) * rate,
              n,
              reference?.[i],
              reference ? n - reference[i]! : ''
            ].join(',')
          )
        ]
      } else {
        if (!points.length) throw Error('No samples yet.')
        data = [
          'time_utc,offset_hz,snr_db',
          ...points.map((p) => [new Date(p.at).toISOString(), p.offset, p.snr].join(','))
        ]
      }
      save(new Blob([data.join('\r\n')], { type: 'text/csv' }), 'csv')
    }
  }
}
