import type { State } from '../domain.ts'
import type { View } from './model.ts'
import type { Tracks } from './analysis.ts'
import { cities } from './cities.mjs'
import { places } from './places.mjs'
import { background } from './background.ts'
import { sameCenter } from './cartography.ts'
import type { ChartLoader } from './chart.ts'
import { coordinates, project } from './projection.ts'
import { orange } from './spectrum.ts'

type Center = State['center']
type Projection = ReturnType<typeof project>
type Camera = { from: number; to: number; value: number; start: number }
type Traffic = ReturnType<typeof trafficLayer>
type Labels = ReturnType<typeof measureCities>
type Canvas = CanvasRenderingContext2D

export { coordinates, project } from './projection.ts'

// Interpolate in octaves. A retarget uses the last displayed scale, so quick
// reversals never wait behind a queue of unfinished animations.
export function advanceZoom(
  previous: Camera | undefined,
  target: number,
  time: number,
  immediate = false
) {
  if (!previous || immediate) return { from: target, to: target, value: target, start: time }
  if (previous.to === target && previous.value === target) return previous
  const { from, start } = previous.to === target ? previous : { from: previous.value, start: time }
  const t = Math.max(0, (time - start) / 180)
  const value = t >= 1 ? target : target * (from / target) ** ((1 - t) ** 3)
  return { from, to: target, value, start }
}

const place = (city: string, lon: number, lat: number, rank = 0) => ({
  name: city.toUpperCase(),
  lat,
  lon,
  rank,
  font:
    (rank ? 'bold ' : '') +
    (rank === 2 ? 14 : rank === 1 ? 11 : 10) +
    'px "Segoe UI", Arial, sans-serif',
  spacing: (rank ? 2.3 : 1.6) + 'px'
})

function label(c: Canvas, p: ReturnType<typeof place>) {
  c.font = p.font
  c.letterSpacing = p.spacing
}
function measureCities(c: Canvas, center: Center) {
  const { offset } = coordinates(center)
  const nearby = places.filter(
    ([name, lon, lat]) =>
      Math.abs(lat - center.lat) < 25 &&
      !cities.some(
        ([other, x, y]) => name === other && Math.abs(x - lon) < 0.15 && Math.abs(y - lat) < 0.15
      )
  )
  c.save()
  const labels = [...cities, ...nearby]
    .flatMap(([name, lon, lat, rank]) => {
      const [x, y] = offset(lat, lon)
      if (Math.abs(x) > 1400 || Math.abs(y) > 1400) return []
      const p = place(name, lon, lat, rank)
      label(c, p)
      return [{ ...p, x, y, width: c.measureText(p.name).width }]
    })
    .sort((a, b) => b.rank - a.rank)
  c.restore()
  return { center, labels }
}
// Reserve the controls, range labels and live targets before placing cities.
// Boxes use a center and half-extents in CSS pixels at the current zoom.
type Box = [x: number, y: number, rx: number, ry: number]
function drawCities(
  c: Canvas,
  { labels }: Labels,
  nm: number,
  w: number,
  h: number,
  used: Box[],
  contacts: Traffic['contacts'],
  selected: string | undefined,
  regional: boolean
) {
  for (const p of contacts) {
    const x = w / 2 + p.x * nm,
      y = h / 2 + p.y * nm
    if (x < 0 || x > w || y < 0 || y > h) continue
    const tracked = p.hex === selected
    const size = tracked ? 20 : regional ? 9 : 14
    used.push([x, y, size, size])
    if (tracked || !regional) used.push([x + (x > w - 110 ? -55 : 55), y - 5, 40, tracked ? 20 : 12])
  }
  c.save()
  c.textBaseline = 'middle'
  c.textAlign = 'left'
  c.lineJoin = 'round'
  for (const p of labels) {
    const x = w / 2 + p.x * nm,
      y = h / 2 + p.y * nm
    if (x < p.width / 2 || x > w - p.width / 2 || y < 20 || y > h - 10) continue
    const rx = p.width / 2 + 5
    const vacant = (top: number) =>
      top >= 9 &&
      top <= h - 9 &&
      !used.some(([cx, cy, cw, ch]) => Math.abs(x - cx) < rx + cw && Math.abs(top - cy) < 10 + ch)
    const offsets = p.rank === 2 ? [-16, 16, -33, 33, -49, 49] : p.rank ? [-14, 14] : [0]
    const dy = offsets.find((delta) => vacant(y + delta))
    if (dy === undefined) continue
    const left = x - p.width / 2,
      top = y + dy
    used.push([x, top, rx, 10])
    label(c, p)
    if (p.rank) {
      c.strokeStyle = '#b8c5c790'
      c.lineWidth = 1
      if (Math.abs(dy) > 20) {
        c.beginPath()
        c.moveTo(x, y)
        c.lineTo(x, top - Math.sign(dy) * 10)
        c.stroke()
      }
      c.strokeRect(x - 2.2, y - 2.2, 4.4, 4.4)
    }
    c.strokeStyle = '#1c2832dc'
    c.lineWidth = 3.2
    c.strokeText(p.name, left, top)
    c.fillStyle = p.rank === 2 ? '#ccd1cf' : p.rank ? '#a3b2b9' : '#83969f'
    c.fillText(p.name, left, top)
  }
  c.restore()
}
function instruments(
  c: Canvas,
  w: number,
  h: number,
  { point, nm }: Projection,
  zoom: number,
  rings: boolean
) {
  const used: Box[] = [
    [35, 94, 33, 81],
    [w - 35, 42, 25, 36],
    [145, h - 30, 144, 21],
    [w - 73, h - 36, 62, 28]
  ]
  if (rings) {
    used.push([w / 2, h / 2, 11, 11])
    c.save()
    c.textAlign = 'center'
    c.font = '11px Code'
    const step =
      zoom <= 0.2 ? 50 : ([1, 2, 5, 10, 20, 50, 100, 200, 500].find((n) => nm * n > w / 18) ?? 500)
    for (let n = step; n * nm < Math.hypot(w, h) / 2; n += step) {
      const rim = n === 200
      c.strokeStyle = rim ? '#ff955dbb' : '#b7c8d373'
      c.lineWidth = rim ? 1.25 : 0.85
      c.setLineDash(rim ? [7, 4] : [3, 4])
      c.beginPath()
      c.arc(w / 2, h / 2, n * nm, 0, Math.PI * 2)
      c.stroke()
      const x = w / 2 - n * nm * 0.866,
        y = h / 2 + n * nm * 0.5
      if (x < 25 || y > h - 12) continue
      used.push([x, y, 24, 8])
      c.fillStyle = '#101820dd'
      c.fillRect(x - 22, y - 7, 44, 14)
      c.fillStyle = rim ? '#ffae78' : '#acbfce'
      c.fillText(n + ' NM', x, y + 4)
    }
    c.setLineDash([])
    c.beginPath()
    c.arc(w / 2, h / 2, 5, 0, Math.PI * 2)
    c.fillStyle = orange
    c.fill()
    c.beginPath()
    c.arc(w / 2, h / 2, 10, 0, Math.PI * 2)
    c.strokeStyle = orange
    c.stroke()
    c.restore()
  }
  if (zoom >= 0.5)
    for (const [lat, lon, id] of [
      [47.45, -122.31, 'SEA'],
      [47.91, -122.28, 'PAE'],
      [47.53, -122.3, 'BFI'],
      [47.27, -122.58, 'TIW']
    ] as const) {
      const [x, y] = point(lat, lon)
      c.fillStyle = '#a6bbc9'
      c.fillRect(x - 2, y - 3, 4, 8)
      c.font = '11px Code'
      c.textAlign = 'left'
      c.fillText(id, x + 7, y + 5)
      used.push([x + 14, y, 18, 9])
    }
  return used
}

function trafficLayer(el: HTMLCanvasElement, s: State, tracks: Tracks) {
  const { offset } = coordinates(s.center)
  const flights = new Map(s.flights.map((f) => [f.hex, f]))
  const contacts = []
  for (const button of el.parentElement!.querySelectorAll<HTMLButtonElement>('.contact')) {
    const f = flights.get(button.dataset.v ?? '')
    if (!f || f.lat == null || f.lon == null) {
      button.hidden = true
      continue
    }
    const [x, y] = offset(f.lat, f.lon)
    const trail = tracks.get(f.hex)
    const path = trail.length > 1 ? new Path2D() : null
    if (path) {
      let last = -Infinity
      for (const p of trail) {
        if (p.lat == null || p.lon == null) continue
        const [u, v] = offset(p.lat, p.lon)
        if (p.seen - last > 12000) path.moveTo(u, v)
        else path.lineTo(u, v)
        last = p.seen
      }
    }
    contacts.push({ button, x, y, path, hex: f.hex })
  }
  return { flights: s.flights, center: s.center, contacts }
}
function drawTraffic(
  c: Canvas,
  w: number,
  h: number,
  nm: number,
  contacts: Traffic['contacts'],
  selected: string | undefined
) {
  c.save()
  c.translate(w / 2, h / 2)
  c.scale(nm, nm)
  c.lineWidth = 1.5 / nm
  for (const { button, x, y, path, hex } of contacts) {
    const px = w / 2 + x * nm,
      py = h / 2 + y * nm
    const hidden = px < 0 || px > w || py < 0 || py > h
    if (button.hidden !== hidden) button.hidden = hidden
    if (!hidden) {
      button.style.transform = `translate3d(${px - 17}px,${py - 17}px,0)`
      button.classList.toggle('west', px > w - 110)
    }
    if (path) {
      c.strokeStyle = hex === selected ? orange : '#eeeade88'
      c.stroke(path)
    }
  }
  c.restore()
}

// Resizing the backing store discards the GPU texture. Allocate in physical
// pixel blocks and let the viewport clip a modest overhang during a drag.
export function allocation(pixels: number, current: number) {
  if (current >= pixels && current - pixels < 768) return current
  return Math.ceil(pixels / 256) * 256
}
function viewport(el: HTMLCanvasElement): [Canvas, number, number] {
  const { width: w, height: h } = el.parentElement!.getBoundingClientRect()
  const d = Math.min(devicePixelRatio, 2)
  const width = allocation(Math.ceil(w * d), el.width)
  const height = allocation(Math.ceil(h * d), el.height)
  if (width !== el.width) el.width = width
  if (height !== el.height) el.height = height
  const cssWidth = width / d + 'px',
    cssHeight = height / d + 'px'
  if (el.style.width !== cssWidth) el.style.width = cssWidth
  if (el.style.height !== cssHeight) el.style.height = cssHeight
  const c = el.getContext('2d')!
  c.setTransform(d, 0, 0, d, 0, 0)
  return [c, w, h]
}

// Reuse composited layers for the offline terrain. Only the station overlay
// needs a new raster when the viewport or a track changes.
export function flightMap(load: ChartLoader, repaint: () => void, notify: (message: string) => void) {
  const chart = background(load, repaint, notify)
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const layers = new WeakMap<HTMLCanvasElement, { camera: Camera; traffic: Traffic }>()
  let labels: Labels | undefined
  return (el: HTMLCanvasElement, s: State, v: View, tracks: Tracks, time: number) => {
    const last = layers.get(el)
    const camera = advanceZoom(last?.camera, v.mapZoom, time, reduced.matches)
    const zoom = camera.value
    const [c, w, h] = viewport(el)
    if (!w || !h) return false
    const projection = project(s.center, zoom, w, h)
    const { nm } = projection
    chart(el, s.center, projection, zoom, w, h)
    c.clearRect(0, 0, w + 1, h + 1)
    if (!labels || !sameCenter(labels.center, s.center)) labels = measureCities(c, s.center)
    const used = instruments(c, w, h, projection, zoom, v.rings)
    const traffic =
      last?.traffic.flights === s.flights && sameCenter(last.traffic.center, s.center)
        ? last.traffic
        : trafficLayer(el, s, tracks)
    layers.set(el, { camera, traffic })
    const selected = v.flight ?? s.flights[0]?.hex
    drawCities(c, labels, nm, w, h, used, traffic.contacts, selected, zoom < 0.5)
    drawTraffic(c, w, h, nm, traffic.contacts, selected)
    return zoom !== v.mapZoom
  }
}
