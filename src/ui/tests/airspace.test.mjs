import { test } from 'node:test'
import assert from 'node:assert/strict'
import { project, advanceZoom, allocation } from '../airspace.ts'
import { initialView, update } from '../model.ts'
import { flightHistory } from '../analysis.ts'

test('a resize drag can reuse the surface without underallocating or retaining huge textures', () => {
  const start = allocation(1100, 0)
  for (let w = 800; w < 1200; w++) assert.equal(allocation(w, start), start)
  assert.equal(allocation(512, 4096), 512)
  assert.ok(allocation(2049, 2048) >= 2049)
})

test('zoom is time based, reversible in flight and exact at both limits', () => {
  const base = advanceZoom(undefined, 1, 0)
  const start = advanceZoom(base, 2, 30)
  assert.equal(start.value, 1)
  const half = advanceZoom(start, 2, 120)
  assert.ok(half.value > 1 && half.value < 2)
  assert.equal(advanceZoom(advanceZoom(start, 2, 60), 2, 120).value, half.value)
  const reversed = advanceZoom(half, 0.125, 120)
  assert.equal(reversed.value, half.value)
  assert.equal(advanceZoom(reversed, 0.125, 300).value, 0.125)
  assert.equal(advanceZoom(half, 4, 120, true).value, 4)
  assert.equal(update(initialView, { type: 'mapZoom', value: 10 }).mapZoom, 4)
  assert.equal(update(initialView, { type: 'mapZoom', value: 0.01 }).mapZoom, 0.125)
})
test('resizing or changing range keeps the map center fixed and scales all displacements together', () => {
  const origin = { lat: 47.57, lon: -122.38 }
  for (const [zoom, w, h] of [
    [0.125, 700, 440],
    [1, 1080, 710],
    [4, 2320, 1400]
  ]) {
    const p = project(origin, zoom, w, h)
    assert.deepEqual(p.point(origin.lat, origin.lon), [w / 2, h / 2])
    const [x, y] = p.point(origin.lat + 0.1, origin.lon)
    assert.ok(Math.abs(x - w / 2) < 1e-7)
    assert.ok(Math.abs(y - h / 2 + (((6371008.8 / 1852) * Math.PI) / 1800) * p.nm) < 1e-7)
  }
})
test('one click fits a regional ring and another returns to the exact previous zoom', () => {
  const toggle = { type: 'mapRange' }
  const local = update(initialView, { type: 'mapZoom', value: 1.375 })
  const fit = update(local, toggle)
  assert.equal(fit.mapZoom, 0.125)
  assert.equal(update(fit, toggle).mapZoom, local.mapZoom)
  const wheel = update(local, { type: 'mapZoom', value: 0.01 })
  assert.equal(update(wheel, toggle).mapZoom, local.mapZoom)
})
test('flight history keeps fixes between frames, skips duplicates and evicts expired contacts', () => {
  const history = flightHistory()
  for (let i = 1; i <= 400; i++) {
    const fixes = [{ hex: 'abc', seen: i * 1000, lat: 0, lon: i / 1000 }]
    history.update(fixes, i * 1000)
    history.update(fixes, i * 1000)
  }
  const historyA = history.get('abc')
  assert.equal(historyA.length, 301)
  assert.equal(historyA.at(-1).lon, 0.4)
  history.update([], 401000)
  assert.equal(history.get('abc').length, 0)
})
