import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as Effect from 'effect/Effect'
import {
  endpoint,
  pack,
  unpack,
  profileName,
  profileDirectory,
  profilePlatform
} from '../src/protocol.ts'
import { tcpAddress, tcpSettings } from '../src/radio.ts'
import { defaultConfig } from '../src/domain.ts'
test('binary frame parser tolerates arbitrary splits and combined messages', () => {
  const inputs = [
    { type: 'error' as const, message: 'offline' },
    { type: 'audio' as const, pcm: Buffer.from([1, 2, 3, 4]) },
    { type: 'spectrum' as const, bins: Buffer.alloc(2048), peak: -40 }
  ]
  const wire = Buffer.concat(inputs.map(pack))
  for (const step of [1, 2, 9, 312, 4096]) {
    const results: unknown[] = []
    const push = unpack()
    for (let i = 0; i < wire.length; i += step) results.push(...push(wire.subarray(i, i + step)))
    assert.deepEqual(results, inputs)
  }
})
test('binary frames reject oversized, malformed and mislabeled payloads', () => {
  assert.throws(() => unpack()(Buffer.from('ffffffff', 'hex')), /length/)
  assert.throws(() => unpack()(Buffer.from('00000000', 'hex')), /length/)
  assert.throws(() => unpack()(Buffer.from('0000000103', 'hex')), /Unknown/)
  assert.throws(() => unpack()(Buffer.from('000000020100', 'hex')), /PCM/)
  assert.throws(() => unpack()(Buffer.from('0000000102', 'hex')), /spectrum/)
  assert.throws(() => unpack()(pack({ type: 'spectrum', bins: Buffer.alloc(2048), peak: NaN })))
  const invalid = Buffer.from('\0{"type":"status","state":{}}')
  const length = Buffer.alloc(4)
  length.writeUInt32BE(invalid.length)
  assert.throws(() => unpack()(Buffer.concat([length, invalid])))
})
test('paths do not accept profile traversal and rtl_tcp settings use network byte order', () => {
  assert.throws(() => profileName('../abc'))
  assert.throws(() => tcpAddress('127.0.0.1:99999'))
  const settings = tcpSettings(defaultConfig)
  assert.equal(settings[0], 2)
  assert.equal(settings.readUInt32BE(1), 2400000)
  assert.equal(settings.readUInt32BE(6), 94900000)
})

test('racing callers publish one complete station key and preserve legacy credentials', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bandshift-key-'))
  const previous = process.env.BANDSHIFT_HOME
  process.env.BANDSHIFT_HOME = dir
  t.after(() => {
    if (previous === undefined) delete process.env.BANDSHIFT_HOME
    else process.env.BANDSHIFT_HOME = previous
    rmSync(dir, { recursive: true, force: true })
  })
  await Effect.runPromise(
    Effect.gen(function* () {
      const open = endpoint('fixture')
      const peers = yield* Effect.all(
        Array.from({ length: 24 }, () => open),
        { concurrency: 'unbounded' }
      )
      const first = peers[0]!
      assert.ok(peers.every((ep) => ep.key === first.key && ep.socketPath === first.socketPath))
      assert.equal(first.dir, profileDirectory('fixture'))
      assert.deepEqual(readdirSync(first.dir), ['station.key'])
      const id = createHash('sha256').update(first.key).digest('hex').slice(0, 32)
      assert.equal(
        first.socketPath,
        process.platform === 'win32' ? '\\\\.\\pipe\\bandshift-' + id : join(first.dir, 'station.sock')
      )

      const file = join(first.dir, 'station.key')
      const legacy = '1'.repeat(64)
      writeFileSync(file, '')
      yield* Effect.all(
        [
          open.pipe(Effect.tap((ep) => Effect.sync(() => assert.equal(ep.key, legacy)))),
          Effect.sleep(25).pipe(Effect.andThen(Effect.sync(() => writeFileSync(file, legacy))))
        ],
        { concurrency: 2 }
      )
      writeFileSync(file, 'invalid')
      assert.match((yield* Effect.flip(open)).message, /key unavailable/)
      assert.equal(readFileSync(file, 'utf8'), 'invalid')
    }).pipe(Effect.provide(profilePlatform))
  )
})
