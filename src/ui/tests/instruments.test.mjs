import { test } from 'node:test'
import assert from 'node:assert/strict'
import { audioHistory } from '../audio.ts'
import { faxReceiver, faxWidth, integrator, lineOffset, nearPeak } from '../instruments.ts'
import { measure, spectrum } from '../spectrum.ts'
import { detections } from '../model.ts'
import { button } from '../messages.ts'
import { project } from '../airspace.ts'
import { initialView, update } from '../model.ts'
import { previewMemories, mergeMemories } from '../memories.ts'

test('UI navigation and plot state have no effect on station-owned tuning', () => {
  let v = initialView
  for (let page = 0; page < 5; page++) v = update(v, { type: 'page', value: page })
  assert.equal(v.page, 4)
  assert.equal(initialView.page, 0)
  assert.equal(button('toggle', 'source'), undefined)
  assert.equal(button('tune', '100'), undefined)
})
test('audio rewind wraps exactly at one minute without exposing old samples', () => {
  const history = audioHistory()
  const bytes = new Uint8Array([3, 255, 127, 0, 128, 255, 255, 0, 0])
  history.push(bytes.subarray(1))
  const out = new Float32Array(4)
  history.read(0, out)
  assert.deepEqual([...out], [32767 / 32768, -1, -1 / 32768, 0])
  assert.equal(history.peak(0, 4), 1)
  history.push(new Uint8Array(48000 * 60 * 2 - 4))
  history.push(bytes.subarray(1))
  history.read(history.end - 4, out)
  assert.deepEqual([...out], [32767 / 32768, -1, -1 / 32768, 0])
  assert.equal(history.first, 6)
  history.reset()
  assert.equal(history.end, 0)
  history.read(0, out)
  assert.deepEqual([...out], [0, 0, 0, 0])
})
test('weather fax demodulates black, gray and white and preserves phase through chunks', () => {
  const tones = new Int16Array(72000)
  for (let n = 0; n < tones.length; n++) {
    const hz = [1500, 1900, 2300][Math.floor(n / 24000)]
    tones[n] = Math.round(12000 * Math.cos((2 * Math.PI * n * hz) / 48000))
  }
  const bytes = new Uint8Array(tones.buffer)
  const full = faxReceiver(),
    split = faxReceiver()
  full.push(bytes)
  for (let n = 0; n < bytes.length; n += 514) split.push(bytes.subarray(n, n + 514))
  assert.equal(full.total, 3)
  assert.equal(full.rows[0].length, faxWidth)
  assert.deepEqual(full.rows, split.rows)
  const means = full.rows.map((row) => row.slice(20).reduce((a, b) => a + b, 0) / (faxWidth - 20))
  assert.ok(means[0] < 6 && Math.abs(means[1] - 127.5) < 4 && means[2] > 249, JSON.stringify(means))
  assert.equal(lineOffset(100, -0.5, 300), 950)
  assert.equal(lineOffset(900, 1, 300), 200)
})
test('H I on/off profiles use linear power and immutable comparison snapshots', () => {
  const avg = integrator(2)
  assert.equal(avg.snapshot(), null)
  avg.add(Uint8Array.of(200, 80))
  const off = avg.snapshot()
  avg.add(Uint8Array.of(100, 80))
  const diff = avg.snapshot(off)
  assert.ok(Math.abs(diff[0] + 3.0103) < 0.001)
  assert.ok(Math.abs(diff[1]) < 0.000001)
  avg.clear()
  assert.equal(avg.count, 0)
  assert.throws(() => avg.add(new Uint8Array(1)), RangeError)
})
test('peak offset ignores distant carriers and low-contrast bins', () => {
  const bins = new Uint8Array(2048).fill(94)
  bins[1200] = 255
  bins[1022] = 102
  assert.equal(nearPeak(bins, 2400000), null)
  bins[1022] = 200
  assert.equal(nearPeak(bins, 2400000).offset, (-2 * 2400000) / 2048)
  assert.equal(measure(bins, -20).floor, (94 * 128) / 255 - 128)
})
test('airspace projection wraps the date line and retains a configurable origin', () => {
  const p = project({ lat: 0, lon: 179.9 }, 1, 1000, 600)
  assert.deepEqual(p.point(0, 179.9), [500, 300])
  assert.ok(
    Math.abs(p.point(0, -179.9)[0] - 500 - (((6371008.8 / 1852) * Math.PI) / 900) * p.nm) < 0.001
  )
})
test('burst inspector filters by time and threshold without manufacturing pulses', () => {
  const bursts = [
    { hz: 50, snr: 43, at: 100000 },
    { hz: 50, snr: 30, at: 90000 },
    { hz: 40, snr: 4, at: 80000 },
    { hz: 50, snr: 43, at: 4000 }
  ]
  const { all, selected } = detections({ bursts }, initialView, 100100)
  assert.equal(all.length, 1)
  assert.equal(selected.events.length, 2)
  assert.equal(detections({ bursts }, initialView, 200000).selected, undefined)
})
test('the signal meter follows the selected sideband, independent of a stronger neighbor', () => {
  const bins = new Uint8Array(2048).fill(64)
  bins[1023] = 170
  bins[1025] = 195
  bins[998] = 255
  const read = (mode) => measure(bins, 0, { mode, bw: 2700 }, 2400000).peak
  assert.equal(read('LSB'), (170 * 128) / 255 - 128)
  assert.equal(read('USB'), (195 * 128) / 255 - 128)
  assert.equal(read('AM'), read('USB'))
})
test('bookmark review collapses duplicate modes and preserves unchosen names', () => {
  const station = { name: 'Station', hz: 1000000, mode: 'AM' }
  const existing = [station, { ...station, name: 'Other side', mode: 'USB' }]
  const incoming = [
    { ...station, name: 'New label' },
    station,
    existing[1],
    { ...station, name: 'Another', hz: 1100000 }
  ]
  const preview = previewMemories(existing, incoming)
  assert.equal(preview.skipped.length, 1)
  assert.deepEqual(
    preview.rows.map((row) => row.kind),
    ['replace', 'same', 'add']
  )
  const additions = mergeMemories(preview, new Set([2]))
  assert.deepEqual(additions.bank, [...existing, incoming[3]])
  const all = mergeMemories(preview, new Set([0, 1, 2]))
  assert.deepEqual(all.bank, [incoming[0], existing[1], incoming[3]])
  assert.equal(all.replaced, 1)
  assert.equal(existing[0].name, 'Station')
})

test('file parser rejections and in-use names are disclosed in the preview', () => {
  const one = { name: 'Shortwave', hz: 9001000, mode: 'AM' }
  const preview = previewMemories([one], {
    add: [{ ...one, name: 'shortWAVE', hz: 8000000 }],
    skipped: [{ name: 'X', reason: 'unsupported mode' }]
  })
  assert.equal(preview.rows.length, 0)
  assert.deepEqual(
    preview.skipped.map((x) => x.reason),
    ['unsupported mode', 'duplicate name']
  )
})
test('a frozen plot preserves its readout while later FFT frames arrive', () => {
  const chart = spectrum({ getContext: () => null })
  const s = {
    config: { mode: 'WFM', bw: 150000, source: 'demo' },
    sources: [{ id: 'demo', rate: 2400000 }]
  }
  const frame = (n) => ({ bins: new Uint8Array(2048).fill(n), peak: 0 })
  chart.push(frame(80), initialView, 0, s)
  chart.hold(true)
  chart.push(frame(90), { ...initialView, frozen: true }, 100, s)
  assert.equal(chart.latest.peak, (80 * 128) / 255 - 128)
  chart.hold(false)
  assert.equal(chart.latest.peak, (90 * 128) / 255 - 128)
  chart.reset()
  assert.equal(chart.latest, undefined)
})
