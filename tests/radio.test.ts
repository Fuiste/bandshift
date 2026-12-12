import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { defaultConfig, defaults } from '../src/domain.ts'
import { connectRadio } from '../src/radio.ts'

const exe = join(import.meta.dirname, '..', 'dist', 'bin', 'bandshift-dsp.exe')
const native = {
  skip: process.platform !== 'win32' || !existsSync(exe) ? 'Build the Windows DSP worker first' : false,
  timeout: 6000
}
const replay = { ...defaultConfig, source: 'file' }
function fixture(t: TestContext, data: Buffer) {
  const file = join(tmpdir(), 'bandshift-' + randomUUID() + '.cu8')
  writeFileSync(file, data, { flag: 'wx' })
  t.after(() => unlinkSync(file))
  return { ...defaults.inputs, file }
}

test('reject incomplete I/Q pairs and recordings shorter than one spectrum frame before spawn', async (t) => {
  for (const size of [239998, 240001]) {
    const input = fixture(t, Buffer.alloc(size))
    await assert.rejects(
      connectRadio(
        exe,
        replay,
        input,
        undefined,
        false,
        () => {},
        () => {}
      ),
      size % 2 ? /interleaved/ : /too short.*240,000 bytes.*50 ms/
    )
  }
})

test(
  'replay sends one pass and drains even the final short I/Q and PCM blocks before completion',
  native,
  async (t) => {
    const raw = Buffer.alloc(240000)
    for (let i = 0; i < raw.length; ++i) raw[i] = (i * 13 + (i >> 11)) & 255
    const iq: Buffer[] = [],
      pcm: Buffer[] = [],
      events: string[] = []
    const done = Promise.withResolvers<void>()
    const link = await connectRadio(
      exe,
      replay,
      fixture(t, raw),
      undefined,
      true,
      (sample) => {
        events.push(sample.type)
        if (sample.type === 'iq') iq.push(sample.data)
        if (sample.type === 'audio') pcm.push(sample.pcm)
      },
      (message) => {
        events.push(message)
        done.resolve()
      }
    )
    t.after(() => link.close())
    await done.promise
    await link.close()
    assert.deepEqual(Buffer.concat(iq), raw)
    assert.equal(Buffer.concat(pcm).length, 4800)
    assert.equal(events.filter((e) => e === 'spectrum').length, 1)
    assert.equal(events.filter((e) => e === 'Replay complete').length, 1)
    assert.equal(events.at(-1), 'Replay complete')
  }
)

test('stopping an in-flight replay does not signal completion or an error', native, async (t) => {
  const notices: string[] = []
  const link = await connectRadio(
    exe,
    replay,
    fixture(t, Buffer.alloc(4800000, 127)),
    undefined,
    false,
    () => {},
    (msg) => notices.push(msg)
  )
  await link.close()
  assert.deepEqual(notices, [])
})
