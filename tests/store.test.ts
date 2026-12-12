import { Effect } from 'effect'
import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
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
test('recovery uses committed projection, event cursor and command receipts', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bandshift-store-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const useStore = (
    run: (db: Effect.Success<ReturnType<typeof openStore>>) => Effect.Effect<void, unknown>
  ) =>
    Effect.runPromise(
      Effect.scoped(Effect.flatMap(openStore(dir), run)).pipe(Effect.provide(NodeFileSystem.layer))
    )
  await useStore((db) =>
    Effect.gen(function* () {
      yield* db.commit('settings', { bank: [] }, 'first', 'payload')
      const duplicate = yield* Effect.exit(
        db.commit('settings', { center: { lat: 0, lon: 0 } }, 'first', 'payload')
      )
      assert.equal(duplicate._tag, 'Failure')
      assert.equal(db.revision, 1)
    })
  )
  await useStore((db) =>
    Effect.gen(function* () {
      assert.deepEqual(db.value.bank, [])
      assert.equal(db.revision, 1)
      assert.equal((yield* db.events(0)).events.length, 1)
      assert.equal((yield* db.receipt('first'))?.revision, 1)
      for (let n = 0; n < 24; n++) yield* db.commit('progress', {})
      const first = yield* db.events(0)
      assert.equal(first.next, 20)
      assert.ok(first.hasMore)
      const last = yield* db.events(first.next)
      assert.equal(last.events.length, 5)
      assert.ok(!last.hasMore)
      assert.ok((yield* db.events(99)).gap)
    })
  )
})
test('captures finalize their headers and preserve i/q center', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bandshift-audio-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const a = yield* openCapture(dir, defaultConfig, 'audio', 10)
        yield* a.write(Buffer.alloc(480000, 1))
        yield* a.write(Buffer.alloc(192000, 2))
        const wav = readFileSync((yield* a.finish).file!)
        assert.equal(wav.readUInt32LE(40), 672000)
        assert.equal(wav.length, 672044)
        assert.equal(wav[480043], 1)
        assert.equal(wav[480044], 2)
        assert.equal((yield* Effect.exit(a.write(Buffer.alloc(256))))._tag, 'Failure')
        const b = yield* openCapture(dir, defaultConfig, 'iq', 10)
        yield* b.write(Buffer.alloc(10000))
        assert.equal(yield* sigmfCenter((yield* b.finish).file!), defaultConfig.hz)
      })
    ).pipe(Effect.provide(NodeFileSystem.layer))
  )
})
