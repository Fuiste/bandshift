import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { coverage, includes, sameCenter } from '../cartography.ts'
import { project } from '../projection.ts'

test('a cached chart covers every corner at minimum zoom, including portrait and ultrawide', () => {
  const center = { lat: 57, lon: -125 }
  assert.ok(sameCenter(center, { ...center }))
  assert.ok(!sameCenter(center, { ...center, lon: 10 }))
  for (const [w, h] of [
    [960, 720],
    [480, 900],
    [3440, 540],
    [700, 2100],
    [1110, 770]
  ]) {
    const { nm } = project(center, 0.125, w, h)
    const bounds = coverage(w, h)
    assert.ok(bounds.east * nm >= w / 2 && bounds.south * nm >= h / 2)
  }
  assert.ok(includes(coverage(1080, 760), coverage(1220, 700)))
  assert.ok(!includes(coverage(1080, 760), coverage(3000, 700)))
})

test('all 5° atlas cells contain bounded paths and each indexed layer has data', () => {
  const data = readFileSync(new URL('../world.atlas', import.meta.url))
  const offsets = new Uint32Array(data.buffer, data.byteOffset, 72 * 36 + 1)
  const words = new Uint16Array(
    data.buffer,
    data.byteOffset + offsets.byteLength,
    (data.byteLength - offsets.byteLength) / 2
  )
  const layers = new Set()
  assert.equal(offsets[0], 0)
  assert.equal(offsets.at(-1), words.length)
  for (let cell = 0; cell < offsets.length - 1; cell++) {
    let i = offsets[cell]
    const end = offsets[cell + 1]
    while (i < end) {
      const layer = words[i++],
        n = words[i++]
      layers.add(layer)
      assert.ok(n >= (layer < 4 ? 3 : 2))
      for (let j = 0; j < 2 * n; j++) if (words[i++] > 50000) assert.fail('out of cell')
    }
    assert.equal(i, end)
  }
  assert.deepEqual(layers, new Set([0, 1, 2, 3, 4, 5, 6, 7]))
})
