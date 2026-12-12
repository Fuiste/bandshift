import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pack, unpack, profileName } from '../src/protocol.ts'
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
    const push = unpack((e) => results.push(e))
    for (let i = 0; i < wire.length; i += step) push(wire.subarray(i, i + step))
    assert.deepEqual(results, inputs)
  }
  assert.throws(() => unpack(() => {})(Buffer.from('ffffffff', 'hex')))
})
test('paths do not accept profile traversal and rtl_tcp settings use network byte order', () => {
  assert.throws(() => profileName('../abc'))
  assert.throws(() => tcpAddress('127.0.0.1:99999'))
  const settings = tcpSettings(defaultConfig)
  assert.equal(settings[0], 2)
  assert.equal(settings.readUInt32BE(1), 2400000)
  assert.equal(settings.readUInt32BE(6), 94900000)
})
