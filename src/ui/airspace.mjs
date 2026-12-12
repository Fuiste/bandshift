import { cities } from './cities.mjs'
import { orange, frameCanvas } from './spectrum.mjs'

export function project(center, zoom, w, h) {
  const factor = Math.max(0.01, Math.cos((center.lat * Math.PI) / 180))
  const nm = (w * zoom) / (1.48 * 0.674 * 60)
  return {
    nm,
    point: (lat, lon) => [
      w / 2 + (((lon - center.lon + 540) % 360) - 180) * 60 * nm * factor,
      h / 2 - (lat - center.lat) * 60 * nm
    ]
  }
}

// Interpolate in octaves. A retarget uses the last displayed scale, so quick
// reversals never wait behind a queue of unfinished animations.
export function advanceZoom(previous, target, time, immediate = false) {
  if (!previous || immediate) return { from: target, to: target, value: target, start: time }
  if (previous.to === target && previous.value === target) return previous
  const { from, start } = previous.to === target ? previous : { from: previous.value, start: time }
  const t = Math.max(0, (time - start) / 180)
  const value = t >= 1 ? target : target * (from / target) ** ((1 - t) ** 3)
  return { from, to: target, value, start }
}

const place = (city, lon, lat, rank = 0) => ({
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
const places = cities.map((args) => place(...args))
function label(c, p) {
  c.font = p.font
  c.letterSpacing = p.spacing
}
function measureCities(c) {
  return places.map((p) => {
    label(c, p)
    return { ...p, width: c.measureText(p.name).width }
  })
}
function drawCities(c, labels, point, w, h) {
  const used = []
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
function instruments(c, w, h, { point, nm }, zoom, rings) {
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
    ]) {
      const [x, y] = point(lat, lon)
      c.fillStyle = '#a6bbc9'
      c.fillRect(x - 2, y - 3, 4, 8)
      c.font = '11px Code'
      c.textAlign = 'left'
      c.fillText(id, x + 7, y + 5)
    }
}

// Keep the offline terrain in one composited layer. Only the station overlay
// needs a new raster when the viewport or a track changes.
export function flightMap() {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let mounted, camera, labels
  return (el, s, v, tracks, time) => {
    if (mounted !== el) {
      mounted = el
      camera = undefined
    }
    camera = advanceZoom(camera, v.mapZoom, time, reduced.matches)
    const zoom = camera.value
    const [c, w, h] = frameCanvas(el)
    if (!w || !h) return false
    const projection = project(s.center, zoom, w, h)
    const { point, nm } = projection
    const [x, y] = point(47.57, -122.38)
    const width = 1.48 * 60 * nm * Math.max(0.01, Math.cos((s.center.lat * Math.PI) / 180))
    const height = w * zoom * 1.4
    const image = el.previousElementSibling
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
    const visible = new Map(s.flights.map((f) => [f.hex, f]))
    for (const button of el.parentNode.querySelectorAll('.contact')) {
      const f = visible.get(button.dataset.v)
      if (!f) {
        button.hidden = true
        continue
      }
      const [px, py] = point(f.lat, f.lon)
      const hidden = px < 0 || px > w || py < 0 || py > h
      if (button.hidden !== hidden) button.hidden = hidden
      if (!hidden) {
        button.style.transform = `translate3d(${px - 17}px,${py - 17}px,0)`
        button.classList.toggle('west', px > w - 110)
      }
      const trail = tracks.get(f.hex)
      if (trail.length < 2) continue
      c.beginPath()
      let last = -Infinity
      for (const p of trail) {
        if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon)) continue
        if (p.seen - last > 12000) c.moveTo(...point(p.lat, p.lon))
        else c.lineTo(...point(p.lat, p.lon))
        last = p.seen
      }
      c.lineWidth = 1.5
      c.strokeStyle = button.classList.contains('tracked') ? orange : '#eeeade88'
      c.stroke()
    }
    return zoom !== v.mapZoom
  }
}
