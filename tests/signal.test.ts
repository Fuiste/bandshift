import { test } from 'node:test'
import assert from 'node:assert/strict'
import { detect, peaks, updateTrack, mergeFlights } from '../src/signal.ts'
test('burst fold tolerates jitter, estimates recurrence and evicts stale observations', () => {
  const bins = Buffer.alloc(2048, 60)
  bins[1124] = 122
  bins[1126] = 118
  bins[600] = 240
  const hits = peaks(bins, 433920000, 800000)
  assert.equal(hits.length, 1)
  assert.equal(hits[0]?.hz, 434037188)
  const a = detect([], hits, 0)
  const b = detect(a, hits, 100)
  const c = detect(b, [{ hz: hits[0]!.hz + 7000, snr: 20 }], 6000)
  assert.equal(c[0]?.hz, a[0]?.hz)
  assert.equal(detect(c, [{ hz: hits[0]!.hz + 12500, snr: 20 }], 6010).at(0)?.period, 0)
  assert.equal(c[0]?.period, 6)
  assert.equal(c.length, 2)
  assert.equal(b[0]?.width, 0.1)
  assert.deepEqual(detect(c, [], 97000), [])
})
test('dual feeds keep distinct recent positions with their receiver attribution', () => {
  const a = { hex: 'A', seen: 1, lat: 0, lon: 0 }
  const b = { hex: 'B', seen: 2 }
  const c = { hex: 'A', seen: 3 }
  assert.deepEqual(mergeFlights([a, b], [c], 4), [b, a])
  assert.deepEqual(mergeFlights([a, b], [c], 120001), [c, b])
  assert.deepEqual(mergeFlights([a], [{ ...a, seen: 2 }], 2), [{ ...a, seen: 2 }])
})
test('sparse reports merge only for the same identity', () => {
  const one = { hex: 'A', seen: 0, lat: 45 }
  const next = updateTrack([one], { ...one, seen: 1 }, 'hex')
  assert.equal(next.length, 1)
  assert.equal(updateTrack(next, { ...one, hex: 'B' }, 'hex').length, 2)
})
