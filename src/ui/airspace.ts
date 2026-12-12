import type { State } from '../domain.ts'
import type { View } from './model.ts'
import type { Tracks } from './analysis.ts'
import { cities } from './cities.mjs'
import { orange } from './spectrum.ts'

type Center = State['center']
type Projection = ReturnType<typeof project>
type Camera = { from: number; to: number; value: number; start: number }
type Traffic = ReturnType<typeof trafficLayer>
type Labels = ReturnType<typeof measureCities>
type Canvas = CanvasRenderingContext2D

// Project once into local nautical miles. Pan, scale and viewport placement
// apply the same affine transform to the chart, aircraft and five-minute trails.
export function coordinates(center: Center) {
  const east = 60 * Math.max(0.01, Math.cos((center.lat * Math.PI) / 180))
  const offset = (lat: number, lon: number): [number, number] => [
    (((lon - center.lon + 540) % 360) - 180) * east,
    (center.lat - lat) * 60
  ]
  return { east, offset }
}
export function project(center: Center, zoom: number, w: number, h: number) {
  const { east, offset } = coordinates(center)
  const nm = (w * zoom) / (1.48 * 0.674 * 60)
  return {
    nm,
    chartWidth: 1.48 * nm * east,
    point: (lat: number, lon: number): [number, number] => {
      const [x, y] = offset(lat, lon)
      return [w / 2 + x * nm, h / 2 + y * nm]
    }
  }
}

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
const places = cities.map((city) => place(...city))
function label(c: Canvas, p: ReturnType<typeof place>) {
  c.font = p.font
  c.letterSpacing = p.spacing
}
function measureCities(c: Canvas) {
  return places.map((p) => {
    label(c, p)
    return { ...p, width: c.measureText(p.name).width }
  })
}
function drawCities(c: Canvas, labels: Labels, point: Projection['point'], w: number, h: number) {
  const used: [number, number, number][] = []
  c.save()
  c.textBaseline = 'middle'
  c.textAlign = 'left'
  c.lineJoin = 'round'
  for (const p of labels) {
    const [x, y] = point(p.lat, p.lon)
    if (x < -p.width || x > w + p.width || y < -20 || y > h + 20) continue
    if (
      used.some(([cx, cy, cw]) => Math.abs(x - cx) < (p.width + cw) / 2 + 10 && Math.abs(y - cy) < 26)
    )
      continue
    used.push([x, y, p.width])
    label(c, p)
    const left = x - p.width / 2,
      top = y - (p.rank ? 13 : 0)
    if (p.rank) {
      c.strokeStyle = '#b8c5c790'
      c.lineWidth = 1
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
  if (rings) {
    c.save()
    c.textAlign = 'center'
    c.font = '11px Code'
    const step = [1, 2, 5, 10, 20, 50, 100, 200, 500].find((n) => nm * n > w / 18) ?? 500
    for (let n = step; n * nm < Math.hypot(w, h) / 2; n += step) {
      c.strokeStyle = '#b7c8d373'
      c.lineWidth = 0.85
      c.setLineDash([3, 4])
      c.beginPath()
      c.arc(w / 2, h / 2, n * nm, 0, Math.PI * 2)
      c.stroke()
      c.fillStyle = '#acbfce'
      c.fillText(n + ' NM', w / 2 - n * nm * 0.866, h / 2 + n * nm * 0.5 - 4)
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
    }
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

// Keep the offline terrain in one composited layer. Only the station overlay
// needs a new raster when the viewport or a track changes.
export function flightMap() {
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
    const { point, nm } = projection
    const [x, y] = point(47.57, -122.38)
    const width = projection.chartWidth
    const height = w * zoom * 1.4
    const image = el.previousElementSibling
    if (!(image instanceof HTMLImageElement)) return false
    const outside = x + width / 2 < 0 || x - width / 2 > w || y + height / 2 < 0 || y - height / 2 > h
    image.hidden = outside
    c.clearRect(0, 0, w + 1, h + 1)
    if (!outside) {
      image.style.transform = `translate3d(${x - width / 2}px,${y - height / 2}px,0) scale(${width / 1000},${height / 1400})`
      if (!labels) {
        c.save()
        labels = measureCities(c)
        c.restore()
      }
      drawCities(c, labels, point, w, h)
    }
    instruments(c, w, h, projection, zoom, v.rings)
    const traffic =
      last?.traffic.flights === s.flights && last.traffic.center === s.center
        ? last.traffic
        : trafficLayer(el, s, tracks)
    layers.set(el, { camera, traffic })
    drawTraffic(c, w, h, nm, traffic.contacts, v.flight ?? s.flights[0]?.hex)
    return zoom !== v.mapZoom
  }
}
