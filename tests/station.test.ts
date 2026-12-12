import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync } from 'node:fs'
import { Context, Effect, Layer, ManagedRuntime } from 'effect'
import { Station, stationLayer, type Snapshot } from '../src/station.ts'
import { Radio } from '../src/radio.ts'
import { failure } from '../src/fault.ts'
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
  const s = create(
    (_exe, config, _input, _device, iq) =>
      Effect.sync(() => {
        requested.push(iq)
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
  await s.request({ op: 'record', kind: 'stop' })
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
