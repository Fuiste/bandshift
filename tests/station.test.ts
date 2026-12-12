import { test } from 'node:test'
import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { Context, Deferred, Effect, Fiber, Layer, ManagedRuntime } from 'effect'
import { Station, stationLayer, type Snapshot } from '../src/station.ts'
import { Radio } from '../src/radio.ts'
import { failure } from '../src/fault.ts'
import { openStore } from '../src/store.ts'
import type { Plan } from '../src/domain.ts'

type Drivers = Context.Service.Shape<typeof Radio>
const create = (open: Drivers['open'], scan: Drivers['scan'] = () => Effect.succeed([])) => {
  const dir = mkdtempSync(join(tmpdir(), 'bandshift-layer-'))
  const r = ManagedRuntime.make(stationLayer({ dir, exe: '-' }, Layer.succeed(Radio, { open, scan })))
  return {
    request: (cmd: unknown, id?: string) => r.runPromise(Station.use((s) => s.execute(cmd, id))),
    close: async () => {
      await r.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  }
}
test('a sole RTL input is selected idle and raw capture stops the raw stream on close', async (t) => {
  const requested: boolean[] = []
  const first = Buffer.alloc(131072, Buffer.from([17, 221]))
  const s = create(
    (_exe, config, _input, _device, iq, deliver) =>
      Effect.sync(() => {
        requested.push(iq)
        // Opening a driver waits for the first spectrum. An entire I/Q
        // block can arrive before the recording's writer exists.
        if (iq) deliver({ type: 'iq', data: first })
        deliver({ type: 'spectrum', bins: Buffer.alloc(2048), peak: -128 })
        return {
          config,
          name: 'test',
          retune: () => Effect.fail(failure('driver', 'raw mode change requires reopen'))
        }
      }),
    () => Effect.succeed([{ index: 0, name: 'Test', serial: '1' }])
  )
  t.after(s.close)
  const state = (await s.request({ op: 'status' })) as Snapshot
  assert.equal(state.config.source, 'rtl:0')
  assert.equal(state.running, false)
  const p = (await s.request({ op: 'plan', config: {} })) as Plan
  await s.request({ op: 'apply', id: p.id })
  await s.request({ op: 'record', kind: 'iq' })
  assert.equal(((await s.request({ op: 'status' })) as Snapshot).frames, 1)
  const saved = (await s.request({ op: 'record', kind: 'stop' })) as Snapshot
  assert.deepEqual(readFileSync(saved.journal[0]!.file!), first)
  assert.deepEqual(requested, [false, true, false])
})
test('plans race on a revision, duplicate commands never retune and finalizers release once', async (t) => {
  let opens = 0,
    closes = 0
  const s = create((_exe, config) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        opens++
        return { config, name: 'test' }
      }),
      () =>
        Effect.sync(() => {
          closes++
        })
    )
  )
  t.after(s.close)
  const plan = () => s.request({ op: 'plan', config: {} }) as Promise<Plan>
  const [a, b] = await Promise.all([plan(), plan()])
  const first = { op: 'apply', id: a.id }
  const result = (await s.request(first, 'same')) as Snapshot
  assert.ok(result.running)
  await s.request(first, 'same')
  assert.equal(opens, 1)
  await assert.rejects(s.request({ op: 'apply', id: b.id }), /stale/)
  await assert.rejects(s.request({ op: 'stop' }, 'same'), /reused/)
  await s.request({ op: 'stop' })
  assert.equal(closes, 1)
})
test('failure restores the old verified radio and clients see the error', async (t) => {
  let acquired = 0
  const s = create((_exe, config) =>
    Effect.gen(function* () {
      if (config.hz === 1090000000) return yield* failure('driver', 'fault injection')
      acquired++
      return { name: 'test', config }
    })
  )
  t.after(s.close)
  const tune = async (config: unknown) => {
    const p = (await s.request({ op: 'plan', config })) as Plan
    return s.request({ op: 'apply', id: p.id })
  }
  await tune({})
  await assert.rejects(tune({ job: 'adsb' }), /fault injection/)
  const after = (await s.request({ op: 'status' })) as Snapshot
  assert.equal(after.config.hz, 94900000)
  assert.equal(after.running, true)
  assert.equal(acquired, 2)
  assert.match(after.error!, /restored/)
})
test('clip and pause are independent of recording. loss finalizes the file', async (t) => {
  let lose: (s: string) => void
  let audio: () => void
  const s = create((_exe, config, _input, _device, _iq, deliver, lost) =>
    Effect.sync(() => {
      lose = lost
      audio = () => deliver({ type: 'audio', pcm: Buffer.alloc(9600) })
      return { name: 'test', config }
    })
  )
  t.after(s.close)
  const p = (await s.request({ op: 'plan', config: {} })) as Plan
  await s.request({ op: 'apply', id: p.id })
  await s.request({ op: 'record', kind: 'audio' })
  audio!()
  const snapshot = (await s.request({ op: 'clip' })) as Snapshot
  assert.equal(snapshot.journal.length, 1)
  assert.ok(snapshot.recording)
  lose!('unplugged')
  const after = (await s.request({ op: 'status' })) as Snapshot
  assert.equal(after.error, 'unplugged')
  assert.equal(after.running, false)
  assert.equal(after.journal.length, 2)
})

test(
  'a cancelled request cannot strand a partially opened driver or cancel accepted work',
  { timeout: 3500 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'bandshift-owner-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    let closes = 0
    const started = Deferred.makeUnsafe<void>()
    const finish = Deferred.makeUnsafe<void>()
    let sample!: () => void
    const radio = Layer.succeed(Radio, {
      scan: () => Effect.succeed([]),
      open: (_exe, config, _input, _device, _iq, deliver) =>
        Effect.gen(function* () {
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              closes++
            })
          )
          yield* Deferred.succeed(started, undefined)
          yield* Deferred.await(finish)
          sample = () => deliver({ type: 'audio', pcm: Buffer.alloc(960) })
          return { name: 'fixture', config }
        })
    })
    await Effect.runPromise(
      Effect.gen(function* () {
        const station = yield* Station
        const p = yield* station.execute({ op: 'plan', config: {} })
        const caller = yield* Effect.forkScoped(station.execute({ op: 'apply', id: p.id }, 'tune'))
        yield* Deferred.await(started)
        yield* Fiber.interrupt(caller)
        yield* Deferred.succeed(finish, undefined)
        const state = yield* station.status
        assert.ok(state.running)
        assert.equal(
          (yield* station.execute({ op: 'apply', id: p.id }, 'tune')).receipt,
          state.revision
        )
        yield* station.execute({ op: 'record', kind: 'audio' })
        sample()
        assert.equal((yield* station.status).recording?.kind, 'audio')
      }).pipe(Effect.scoped, Effect.provide(stationLayer({ dir, exe: '-' }, radio)))
    )
    assert.equal(closes, 1)
    const entries = await Effect.runPromise(
      Effect.scoped(openStore(dir).pipe(Effect.map((s) => s.value.journal))).pipe(
        Effect.provide(NodeFileSystem.layer)
      )
    )
    assert.equal(entries.length, 1)
    assert.equal(readFileSync(entries[0]!.file!).readUInt32LE(40), 960)
  }
)

test('failed acquisition frees its scope before restoration, obsolete driver notices are ignored', async (t) => {
  const closed: number[] = []
  const reports: Array<(message: string) => void> = []
  const s = create((_exe, config, _inputs, _device, _iq, deliver, lost) =>
    Effect.gen(function* () {
      const sequence = reports.push(lost)
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          closed.push(sequence)
        })
      )
      if (sequence === 2) return yield* failure('driver', 'incompatible device')
      if (sequence === 3) assert.deepEqual(closed, [1, 2])
      deliver({ type: 'sensor', id: 'test', protocol: 'fixture', celsius: 17 })
      return { name: 'fixture', config }
    })
  )
  t.after(s.close)
  const tune = async (config: unknown) => {
    const p = (await s.request({ op: 'plan', config })) as Plan
    return s.request({ op: 'apply', id: p.id })
  }
  await tune({})
  await assert.rejects(tune({ job: 'adsb' }), /restored/)
  reports[0]!('old input stopped')
  reports[1]!('stale fault')
  const ok = (await s.request({ op: 'status' })) as Snapshot
  assert.ok(ok.running)
  assert.equal(ok.sensors[0]?.celsius, 17)
  reports[2]!('Replay complete')
  const done = (await s.request({ op: 'status' })) as Snapshot
  assert.equal(done.error, null)
  assert.equal(done.running, false)
  assert.deepEqual(closed, [1, 2, 3])
})
