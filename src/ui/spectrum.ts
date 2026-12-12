import type { Config, Mode, State } from '../domain.ts'
import type { View } from './model.ts'
import type { Sample } from './runtime.ts'
import { clamp, fmt, span } from './model.ts'

type Canvas = CanvasRenderingContext2D
type Rgb = [number, number, number]
type Row = Uint8Array | undefined
type Palette = { width: number; offset: number; lo: number; hi: number; bw: number; black: number }
type Frozen = {
  bins: Row
  peak: Row
  history: Row[]
  stamp: number | undefined
  measurements: Levels | undefined
}
export type Levels = ReturnType<typeof measure>

export const orange = '#ff642b',
  ivory = '#eeeadd',
  steel = '#9eb0bc'
export function line(c: Canvas, x: number, y: number, X: number, Y: number, color: string, size = 1) {
  c.beginPath()
  c.lineWidth = size
  c.strokeStyle = color
  c.moveTo(x, y)
  c.lineTo(X, Y)
  c.stroke()
}
export function frameCanvas(el: HTMLCanvasElement): [Canvas, number, number] {
  const rect = el.getBoundingClientRect(),
    d = Math.min(devicePixelRatio, 2)
  if (el.width !== Math.round(rect.width * d) || el.height !== Math.round(rect.height * d)) {
    el.width = Math.round(rect.width * d)
    el.height = Math.round(rect.height * d)
  }
  const c = el.getContext('2d')!
  c.setTransform(d, 0, 0, d, 0, 0)
  return [c, rect.width, rect.height]
}
function layout(w: number, h: number) {
  const left = 50,
    right = w - 5,
    size = right - left,
    mid = (left + right) / 2
  const top = Math.round(h * 0.47)
  return { left, right, size, mid, top, base: top + 36 }
}
export function tuneAt(width: number, x: number, s: State, v: View) {
  const { left, size } = layout(width, 0)
  const { hz, step } = s.config
  const cursor = hz + (clamp((x - left) / size, 0, 1) - 0.5) * span(s, v)
  return Math.round(cursor / step) * step
}
const ramp = (stops: Rgb[]) =>
  Array.from({ length: 256 }, (_, n) => {
    const d = (n * (stops.length - 1)) / 256,
      i = Math.floor(d)
    const a = stops[i]!,
      b = stops[i + 1]!
    const mix = (j: 0 | 1 | 2) => Math.round(a[j] + (b[j] - a[j]) * (d - i))
    return [mix(0), mix(1), mix(2)] as const
  })
const cold = ramp([
  [10, 16, 24],
  [17, 28, 39],
  [28, 44, 60],
  [45, 67, 85],
  [78, 106, 126],
  [122, 149, 164],
  [172, 188, 192],
  [225, 221, 207],
  [253, 244, 214]
])
const warm = ramp([
  [40, 29, 29],
  [73, 39, 27],
  [115, 48, 22],
  [178, 61, 16],
  [235, 74, 16],
  [255, 106, 30],
  [255, 154, 66],
  [255, 203, 129],
  [255, 234, 200]
])
const db = (n: number) => (n * 128) / 255 - 128
const samplePeriod = 100
const rows = 250

export function passband(mode: Mode, bw: number): [number, number] {
  if (mode === 'USB') return [200, 200 + bw]
  if (mode === 'LSB') return [-200 - bw, -200]
  return [-bw / 2, bw / 2]
}
export function measure(
  bins: Uint8Array,
  peak: number,
  config?: Pick<Config, 'mode' | 'bw'>,
  rate = 2400000
) {
  if (config) {
    const [low, high] = passband(config.mode, config.bw)
    const bin = (hz: number) => bins.length / 2 + (hz * bins.length) / rate
    const first = Math.ceil(bin(low))
    const last = Math.floor(bin(high))
    // Narrow filters may not contain a bin center. Use the nearest bin and
    // present the FFT resolution in the readout to avoid false precision.
    const middle = Math.round(bin((low + high) / 2))
    let strongest = 0
    for (let i = Math.min(first, middle); i <= Math.max(last, middle); i++)
      strongest = Math.max(strongest, bins[i] ?? 0)
    peak = db(strongest)
  }
  const histogram = new Uint16Array(256)
  for (const n of bins) histogram[n]!++
  let sum = 0,
    mid = 0
  while (mid < 255 && (sum += histogram[mid]!) < bins.length / 2) mid++
  const floor = db(mid)
  return { peak, floor, snr: peak - floor }
}

// Each line spans 100 ms of elapsed time. Blank lines denote unobserved intervals.
export function spectrum(raster = document.createElement('canvas')) {
  const brush = raster.getContext('2d')
  let current: Row,
    frozen: Frozen | undefined,
    peak: Row,
    lastStamp: number | undefined,
    palette: Palette | undefined,
    measurements: Levels | undefined
  const history = new Array<Row>(rows)
  function paintRow(stamp: number, bins?: Uint8Array) {
    if (!palette || !brush) return
    const { width, offset, lo, hi } = palette
    const y = stamp % rows
    if (!bins) {
      brush.clearRect(0, y, width, 1)
      return
    }
    const row = brush.createImageData(width, 1)
    for (let x = 0; x < width; x++) {
      const table = x >= lo && x <= hi ? warm : cold
      const intensity = clamp(Math.round((db(bins[x + offset]!) - palette.black) * 4.8), 0, 255)
      const rgb = table[intensity]!
      row.data[x * 4] = rgb[0]
      row.data[x * 4 + 1] = rgb[1]
      row.data[x * 4 + 2] = rgb[2]
      row.data[x * 4 + 3] = 255
    }
    brush.putImageData(row, 0, y)
  }
  function draw(el: HTMLCanvasElement, s: State, view: View) {
    const [c, w, h] = frameCanvas(el)
    const { left, right, size, mid, top, base } = layout(w, h)
    const { hz, bw } = s.config
    const range = span(s, view) || 1
    const [low, high] = passband(s.config.mode, bw)
    const bandLeft = clamp(mid + (low / range) * size, left, right)
    const bandRight = clamp(mid + (high / range) * size, left, right)
    const band = Math.max(1, bandRight - bandLeft)
    const bins = frozen ? frozen.bins : current
    const width = (bins?.length || 2048) / 2 ** view.zoom
    const offset = ((bins?.length || 2048) - width) / 2

    const height = h - base
    const yFor = (level: number) => clamp(-level / 110, 0, 1) * top
    const ticks = w < 820 || range < 120000 ? 8 : 12
    c.fillStyle = '#10171e'
    c.fillRect(0, 0, w, h)
    c.font = '11px Code'
    c.textBaseline = 'middle'
    c.textAlign = 'right'
    c.fillStyle = steel
    for (let level = -20; level >= -100; level -= 20) {
      const y = Math.round(yFor(level)) + 0.5
      line(c, left, y, right, y, '#2c3943')
      if (level > -100) c.fillText('−' + Math.abs(level), left - 10, y)
    }
    c.fillText('dBFS', left - 10, top - 10)
    for (let i = 0; i <= ticks; i++) {
      const x = Math.round(left + (size * i) / ticks) + 0.5
      line(c, x, 0, x, top, '#2b3740')
    }
    c.fillStyle = '#ff612420'
    c.fillRect(bandLeft, 0, band, top)
    if (bins) {
      const fill = c.createLinearGradient(0, 0, 0, top)
      fill.addColorStop(0, '#8ba4b899')
      fill.addColorStop(1, '#627c9040')
      const trace = (values: Uint8Array, color: string, paint?: string | CanvasGradient) => {
        c.beginPath()
        for (let i = 0; i < width; i++)
          c.lineTo(left + (i / width) * size, yFor(db(values[i + offset]!)))
        c.strokeStyle = color
        c.lineWidth = paint ? 1.2 : 1
        c.stroke()
        if (paint) {
          c.lineTo(right, top)
          c.lineTo(left, top)
          c.closePath()
          c.fillStyle = paint
          c.fill()
        }
      }
      const peakTrace = frozen ? frozen.peak : peak
      if (view.peak && peakTrace) trace(peakTrace, '#ff8b4f99')
      trace(bins, '#dae1df', fill)
      c.save()
      c.beginPath()
      c.rect(bandLeft, 0, band, top)
      c.clip()
      trace(bins, orange, '#ff62253b')
      c.restore()
      const stamp = frozen?.stamp ?? lastStamp ?? 0
      if (!palette || palette.width !== width || palette.bw !== bw) {
        palette = {
          width,
          offset,
          lo: width * (0.5 + low / range),
          hi: width * (0.5 + high / range),
          bw,
          black: ((frozen?.measurements ?? measurements)?.floor ?? -100) - 9
        }
        raster.width = width
        raster.height = rows
        for (let i = 0; i < rows; i++) paintRow(i, (frozen?.history ?? history)[i])
      }
      const count = (stamp % rows) + 1
      c.save()
      c.translate(left, base)
      c.scale(size / width, -height / rows)
      c.drawImage(raster, 0, 0, width, count, 0, -count, width, count)
      if (count < rows)
        c.drawImage(raster, 0, count, width, rows - count, 0, -rows, width, rows - count)
      c.restore()
    }
    c.fillStyle = '#202b35'
    c.fillRect(0, top, w, 36)
    c.textAlign = 'center'
    const digits = clamp(Math.ceil(Math.log10((ticks * 1e6) / range)) + 1, 1, 6)
    for (let i = 0; i <= ticks * 10; i++) {
      const x = Math.round(left + ((i / 10) * size) / ticks) + 0.5
      line(c, x, top, x, top + (i % 10 ? (i % 5 ? 4 : 7) : 10), i % 10 ? '#52606b' : '#a7b4bb')
      if (i % 10 === 0 && i !== ticks * 10) {
        c.fillStyle = i === ticks * 5 ? orange : '#c6d1d7'
        c.fillText(fmt(hz + range * (i / 10 / ticks - 0.5), digits), x, top + 22, size / ticks - 4)
      }
    }
    for (let i = 0; i < 5; i++) {
      const y = base + Math.round((i * height) / 5) + 0.5
      c.textAlign = 'right'
      c.fillStyle = steel
      c.fillText(i ? '−' + i * 5 + 's' : 'now', left - 10, y + (i ? 0 : 10))
      line(c, left - 5, y, left, y, '#8194a0')
      if (i) line(c, left, y, right, y, '#8ba7b320')
    }
    for (const x of [bandLeft, bandRight]) {
      line(c, x, 0, x, top, '#fa69399c')
      line(c, x, base, x, h, '#fa693988')
    }
    line(c, mid, 0, mid, top, orange, 1.5)
    line(c, mid, base, mid, h, '#ff7b4280')
    c.fillStyle = orange
    c.beginPath()
    c.moveTo(mid - 6, 24)
    c.lineTo(mid, 30)
    c.lineTo(mid + 6, 24)
    c.fill()
    c.font = 'bold 12px Code'
    const label = fmt(hz, hz % 1000 ? 6 : 3),
      tag = c.measureText(label).width + 22
    c.fillRect(mid - tag / 2, 0, tag, 24)
    c.fillStyle = '#151b20'
    c.textAlign = 'center'
    c.fillText(label, mid, 12)
    c.fillStyle = steel
    c.font = '10px Code'
    c.fillText('MHz', right - 17, top + 22)
  }
  return {
    draw,
    get latest() {
      return frozen ? frozen.measurements : measurements
    },
    reset() {
      history.fill(undefined)
      current = frozen = peak = palette = lastStamp = measurements = undefined
    },
    // A frozen view captures immutable frames. Live history keeps moving beneath it.
    hold(on: boolean) {
      frozen = on
        ? {
            bins: current,
            stamp: lastStamp,
            measurements,
            history: history.slice(),
            peak: peak?.slice()
          }
        : undefined
      if (!on) palette = undefined
    },
    clearPeak() {
      peak = undefined
    },
    push(event: Extract<Sample, { type: 'spectrum' }>, view: View, time: number, state: State) {
      const { bins } = event
      if (bins.length !== 2048) return
      measurements = measure(bins, event.peak, state.config, span(state, { zoom: 0 }))
      current = bins
      if (view.peak) {
        if (!peak) peak = bins.slice()
        else for (let i = 0; i < bins.length; i++) peak[i] = Math.max(peak[i]!, bins[i]!)
      }
      const stamp = Math.floor(time / samplePeriod)
      const first = Math.max(stamp - rows, lastStamp ?? stamp)
      for (let i = first + 1; i < stamp; i++) {
        history[i % rows] = undefined
        if (palette && !frozen) paintRow(i)
      }
      history[stamp % rows] = bins
      if (palette && !frozen) paintRow(stamp, bins)
      lastStamp = stamp
    }
  }
}
