import assert from 'node:assert/strict'
import { test } from 'node:test'
import { coordinates, project } from '../projection.ts'

const origins = [
  { lat: 0, lon: 0 },
  { lat: 47.57, lon: -122.38 },
  { lat: 85, lon: 179.99 },
  { lat: -85, lon: -179.99 }
]
const sizes = [
  [1000, 600],
  [720, 720],
  [480, 900],
  [2300, 320]
]
const close = (actual, expected) =>
  assert.ok(Math.abs(actual - expected) < 1e-7, `${actual} differs from ${expected}`)

// Independent spherical destination formula for points around the range ring.
function destination({ lat, lon }, bearing, nm) {
  const rad = Math.PI / 180
  const arc = (nm * 1.852) / 6371.0088
  const phi = lat * rad
  const latitude = Math.asin(
    Math.sin(phi) * Math.cos(arc) + Math.cos(phi) * Math.sin(arc) * Math.cos(bearing)
  )
  const delta = Math.atan2(
    Math.sin(bearing) * Math.sin(arc) * Math.cos(phi),
    Math.cos(arc) - Math.sin(phi) * Math.sin(latitude)
  )
  return [latitude / rad, ((lon + delta / rad + 540) % 360) - 180]
}

test('offset and inverse preserve range and bearing around both poles and the date line', () => {
  for (const center of origins) {
    const { offset, inverse } = coordinates(center)
    assert.deepEqual(offset(center.lat, center.lon), [0, 0])
    assert.deepEqual(inverse(0, 0), [center.lat, center.lon])
    for (const distance of [0.001, 200, 420, 2600]) {
      for (let i = 0; i < 32; i++) {
        const bearing = (i * Math.PI) / 16
        const [lat, lon] = destination(center, bearing, distance)
        const [x, y] = offset(lat, lon)
        close(x, distance * Math.sin(bearing))
        close(y, -distance * Math.cos(bearing))
        const [restoredLat, restoredLon] = inverse(x, y)
        close(restoredLat, lat)
        close(restoredLon, lon)
      }
    }
  }
})

test('the date line is continuous and the antipode has a finite range', () => {
  const { offset, inverse } = coordinates({ lat: 0, lon: 179.9 })
  const [x, y] = offset(0, -179.9)
  close(x, (0.2 * Math.PI * 6371.0088) / (180 * 1.852))
  close(y, 0)
  close(inverse(x, y)[1], -179.9)
  close(Math.hypot(...offset(0, -0.1)), (Math.PI * 6371.0088) / 1.852)
})

test('minimum zoom fits the full 200 NM ring with 5% radial clearance on every aspect', () => {
  for (const center of origins) {
    for (const [w, h] of sizes) {
      const { nm, point } = project(center, 0.125, w, h)
      assert.deepEqual(point(center.lat, center.lon), [w / 2, h / 2])
      close(nm * 210, Math.min(w, h) / 2)
      for (let i = 0; i < 36; i++) {
        const [x, y] = point(...destination(center, (i * Math.PI) / 18, 200))
        close(Math.hypot(x - w / 2, y - h / 2), 200 * nm)
        assert.ok(Math.min(x, y, w - x, h - y) >= 10 * nm - 1e-7)
      }
    }
  }
})

test('zoom increases continuously into the original local scale and doubles on close-ups', () => {
  for (const [w, h] of sizes) {
    const scale = (zoom) => project(origins[1], zoom, w, h).nm
    close(scale(1), w / (1.48 * 0.674 * 60))
    for (const zoom of [0.5, 1, 2]) close(scale(2 * zoom), 2 * scale(zoom))
    let previous = scale(0.125)
    for (let i = 1; i <= 200; i++) {
      const current = scale(0.125 * 2 ** (i / 100))
      assert.ok(current > previous && current < previous * 1.03)
      previous = current
    }
  }
  const resize = (width) => project(origins[1], 0.25, width, 720).nm
  close(resize(720 - 1e-6), resize(720 + 1e-6))
})
