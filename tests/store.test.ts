import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defaultConfig } from '../src/domain.ts'
import { history, openCapture, openStore, sigmfCenter } from '../src/store.ts'
test('30 second pre-roll is chronological across block boundaries', () => {
  const h = history(7)
  h.write(Buffer.from('1234'))
  h.write(Buffer.from('56789'))
  assert.equal(h.snapshot().toString(), '3456789')
  h.write(Buffer.from('abcdefghijkl'))
  assert.equal(h.snapshot().toString(), 'fghijkl')
  h.clear()
  assert.equal(h.snapshot().length, 0)
})
test('recovery uses committed projection, event cursor and command receipts', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bandshift-store-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const db = openStore(dir)
  db.commit('settings', { bank: [] }, 'first', 'payload')
  assert.throws(() => db.commit('settings', { center: { lat: 0, lon: 0 } }, 'first', 'payload'))
  db.close()
  const second = openStore(dir)
  assert.deepEqual(second.value.bank, [])
  assert.equal(second.revision, 1)
  assert.equal(second.events(0).events.length, 1)
  assert.equal(second.receipt('first')?.revision, 1)
  for (let n = 0; n < 24; n++) second.commit('progress', {})
  const first = second.events(0)
  assert.equal(first.next, 20)
  assert.ok(first.hasMore)
  const last = second.events(first.next)
  assert.equal(last.events.length, 5)
  assert.ok(!last.hasMore)
  assert.ok(second.events(99).gap)
  second.close()
})
test('captures finalize their headers and preserve i/q center', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bandshift-audio-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const a = openCapture(dir, defaultConfig, 'audio', 10)
  a.write(Buffer.alloc(192000))
  const wav = readFileSync(a.finish().file!)
  assert.equal(wav.readUInt32LE(40), 192000)
  assert.equal(wav.length, 192044)
  const b = openCapture(dir, defaultConfig, 'iq', 10)
  b.write(Buffer.alloc(10000))
  assert.equal(sigmfCenter(b.finish().file!), defaultConfig.hz)
})
