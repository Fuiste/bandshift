import type { State } from '../domain.ts'

type Center = State['center']
type Pair = [number, number]
const radians = Math.PI / 180
const earthNM = 6371008.8 / 1852
const wrap = (degrees: number) =>
  degrees > 180 ? degrees - 360 : degrees < -180 ? degrees + 360 : degrees

// Azimuthal equidistant projection. Rotate into the station's east, south
// and vertical axes, then scale the horizontal vector by great-circle range.
export function coordinates(center: Center) {
  const sin = Math.sin(center.lat * radians)
  const cos = Math.cos(center.lat * radians)

  const offset = (lat: number, lon: number): Pair => {
    const phi = lat * radians
    const delta = wrap(lon - center.lon) * radians
    const parallel = Math.cos(phi)
    const meridian = parallel * Math.cos(delta)
    const vertical = Math.sin(phi)
    const east = parallel * Math.sin(delta)
    const south = sin * meridian - cos * vertical
    const up = cos * meridian + sin * vertical
    const horizontal = Math.hypot(east, south)
    // The antipode has no unique bearing. Place it at the eastern rim.
    if (horizontal < 1e-15) return up < 0 ? [Math.PI * earthNM, 0] : [0, 0]
    const scale = (earthNM * Math.atan2(horizontal, up)) / horizontal
    return [east * scale, south * scale]
  }

  const inverse = (x: number, y: number): Pair => {
    const distance = Math.hypot(x, y)
    if (!distance) return [center.lat, center.lon]
    const angle = distance / earthNM
    const scale = Math.sin(angle) / distance
    const up = Math.cos(angle)
    const east = x * scale
    const south = y * scale
    const meridian = cos * up + sin * south
    const vertical = sin * up - cos * south
    return [
      Math.atan2(vertical, Math.hypot(meridian, east)) / radians,
      wrap(center.lon + Math.atan2(east, meridian) / radians)
    ]
  }
  return { offset, inverse }
}

// Fit the 200 NM ring plus 5% clearance at minimum zoom. Blend scales
// over two octaves so the local chart keeps its familiar magnification.
function pixelsPerNM(zoom: number, w: number, h: number) {
  const far = Math.min(w, h) / 420
  if (zoom <= 0.125 || !far) return far
  const local = (w * zoom) / (1.48 * 0.674 * 60)
  if (zoom >= 0.5) return local
  const t = Math.log2(zoom / 0.125) / 2
  const regional = far * (zoom / 0.125)
  return regional * (local / regional) ** (t * t * (3 - 2 * t))
}

export function project(center: Center, zoom: number, w: number, h: number) {
  const { offset } = coordinates(center)
  const nm = pixelsPerNM(zoom, w, h)
  const point = (lat: number, lon: number): Pair => {
    const [x, y] = offset(lat, lon)
    return [w / 2 + x * nm, h / 2 + y * nm]
  }
  return { nm, point }
}
