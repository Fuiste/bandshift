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
