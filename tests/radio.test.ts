import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { defaultConfig, defaults } from '../src/domain.ts'
import { Effect, Exit, Scope } from 'effect'
import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import { connectRadio as acquire, scanWorker, sources, tcpSettings } from '../src/radio.ts'

// Tests act as the owner of a receiver scope, just like a tuning session.
async function connectRadio(...args: Parameters<typeof acquire>) {
  const scope = Scope.makeUnsafe()
  const close = () => Effect.runPromise(Scope.close(scope, Exit.void))
  try {
    const link = await Effect.runPromise(
      acquire(...args).pipe(Scope.provide(scope), Effect.provide(NodeFileSystem.layer))
    )
    return { ...link, close }
  } catch (error) {
    await close()
    throw error
  }
}

const exe = join(import.meta.dirname, '..', 'dist', 'bin', 'bandshift-dsp.exe')
const native = {
  skip: process.platform !== 'win32' || !existsSync(exe) ? 'Build the Windows DSP worker first' : false,
  timeout: 6000
}
const replay = { ...defaultConfig, source: 'file' }
const fixtureDll = join(import.meta.dirname, '..', 'native', '.build', 'fixture.dll')
test(
  'a scoped scan returns the in-memory driver and exposes worker failures',
  {
    ...native,
    skip: native.skip || (!existsSync(fixtureDll) && 'Build the native test fixture first')
  },
  async () => {
    const scan = (dll: string) =>
      Effect.runPromise(scanWorker(exe, dll).pipe(Effect.provide(NodeFileSystem.layer)))
    assert.deepEqual(await scan(fixtureDll), [{ index: 0, name: 'Fixture RTL', serial: 'A123' }])
    await assert.rejects(scan(import.meta.filename), /cannot load receiver driver/)
  }
)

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

test('remote sources label the requested frequency as unverified', () => {
  const tcp = sources(defaults.inputs, [], { file: false, rtl: false, soapy: false }).find(
    (s) => s.id === 'tcp'
  )
  assert.match(tcp!.driver, /requested frequency unverified/)
})

test(
  'rtl_tcp discards stale samples and preserves the I/Q boundary after a split handshake',
  native,
  async (t) => {
    const config = { ...defaultConfig, source: 'tcp' }
    const request = tcpSettings(config)
    let command = Buffer.alloc(0)
    let peer: Socket | undefined
    const server = createServer((socket) => {
      peer = socket
      socket.on('error', () => {})
      // End the greeting one byte into a stale I/Q pair.
      socket.write('RTL')
      const greeting = setTimeout(
        () => socket.write(Buffer.from([48, 0, 0, 0, 5, 0, 0, 0, 7, 170])),
        10
      )
      socket.on('close', () => clearTimeout(greeting))
      socket.on('data', (data) => {
        command = Buffer.concat([command, typeof data === 'string' ? Buffer.from(data) : data])
        if (command.length !== request.length) return
        // Simulate a 100 ms queue plus the leftover stale Q byte.
        socket.write(Buffer.alloc(480001, 170))
        const send = setTimeout(() => socket.write(Buffer.alloc(480000, Buffer.from([23, 218]))), 200)
        socket.on('close', () => clearTimeout(send))
      })
    })
    t.after(() => {
      peer?.destroy()
      server.close()
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    const input = { ...defaults.inputs, tcp: '127.0.0.1:' + address.port }
    const frames: Buffer[] = []
    const notices: string[] = []
    const link = await connectRadio(
      exe,
      config,
      input,
      undefined,
      true,
      (sample) => {
        if (sample.type === 'iq') frames.push(sample.data)
      },
      (msg) => notices.push(msg)
    )
    await link.close()
    assert.deepEqual(command, request)
    assert.match(link.name, /requested frequency unverified/)
    assert.ok(frames.length > 0)
    for (const frame of frames)
      assert.ok(frame.equals(Buffer.alloc(frame.length, Buffer.from([23, 218]))))
    assert.deepEqual(notices, [])
  }
)
