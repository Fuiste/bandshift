import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Effect, FileSystem, Layer, Path, Stream } from 'effect'
import { Desktop, execute } from '../src/desktop.ts'
import { StationClient } from '../src/client.ts'
import { captureFolder, wavHeader } from '../src/captures.ts'
import { decodeReplyEffect, type Snapshot } from '../src/contract.ts'
import { audioRate, defaults, type Command } from '../src/domain.ts'
import { profilePlatform } from '../src/protocol.ts'

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped()
  const folder = captureFolder(directory)
  yield* fs.makeDirectory(folder)
  const file = path.join(folder, 'clip.wav')
  const other = path.join(directory, 'other.wav')
  const raw = path.join(folder, 'capture.sigmf-data')
  const state: Snapshot = {
    ...defaults,
    revision: 1,
    running: false,
    recording: null,
    device: null,
    error: null,
    sources: [],
    feed: 'off',
    drops: 0,
    frames: 0,
    flights: [],
    vessels: [],
    sensors: [],
    bursts: [],
    journal: [file, other, raw].map((file, i) => ({
      id: String(i),
      name: 'clip',
      time: '',
      kind: 'audio',
      detail: '',
      file,
      hz: 94900000,
      mode: 'WFM'
    }))
  }
  const calls: Command[] = []
  const revealed: string[] = []
  const pick: string[] = []
  const layer = Layer.merge(
    Layer.succeed(StationClient, {
      request: (command) =>
        Effect.suspend(() => {
          calls.push(command)
          return decodeReplyEffect(command, state).pipe(Effect.orDie)
        }),
      events: Stream.empty
    }),
    Layer.succeed(Desktop, {
      directory,
      choose: () => Effect.sync(() => pick.shift() ?? ''),
      reveal: (file) =>
        Effect.sync(() => {
          revealed.push(file)
        })
    })
  )
  return {
    fs,
    file,
    other,
    raw,
    calls,
    revealed,
    pick,
    run: (input: unknown) => execute(input).pipe(Effect.provide(layer))
  }
})
const check = <A, E>(task: Effect.Effect<A, E, Effect.Services<typeof fixture>>) =>
  Effect.runPromise(task.pipe(Effect.scoped, Effect.provide(profilePlatform)))

test('desktop rejects shutdown, forged paths and malformed commands before station access', () =>
  check(
    Effect.gen(function* () {
      const { run, calls, revealed } = yield* fixture
      for (const cmd of [
        { op: 'shutdown' },
        { op: 'preview', id: '0', file: 'arbitrary' },
        { op: 'plan', config: { hz: -2 } },
        { op: 'reveal', id: 1 },
        null
      ]) {
        assert.ok(yield* Effect.isFailure(run(cmd)))
      }
      assert.deepEqual(calls, [])
      assert.deepEqual(revealed, [])
      yield* run({ op: 'status' })
      assert.deepEqual(calls, [{ op: 'status' }])
    })
  ))

test('recording access requires a journal entry inside this profile, and preview validates WAV data', () =>
  check(
    Effect.gen(function* () {
      const { run, fs, file, other, raw, revealed } = yield* fixture
      for (const f of [file, other, raw]) yield* fs.writeFile(f, Buffer.alloc(60))
      for (const id of ['0', '1', '2', 'missing'])
        assert.ok(yield* Effect.isFailure(run({ op: 'preview', id })))
      assert.ok(yield* Effect.isFailure(run({ op: 'reveal', id: '1' })))
      yield* run({ op: 'reveal', id: '2' })
      assert.deepEqual(revealed, [yield* fs.realPath(raw)])
      const bytes = 60 * 2 * audioRate
      yield* fs.writeFile(file, Buffer.concat([wavHeader(bytes + 4), Buffer.alloc(bytes + 4, 33)]))
      const clip = yield* run({ op: 'preview', id: '0' })
      assert.ok(clip instanceof ArrayBuffer)
      assert.equal(clip.byteLength, bytes + 44)
      assert.equal(new DataView(clip).getUint32(40, true), bytes)
      assert.equal(new Uint8Array(clip).at(-1), 33)
      assert.equal((yield* fs.stat(file)).size, BigInt(bytes + 48))
    })
  ))

test('cancelled selectors and SDR++ preview are local and leave the receiver untouched', () =>
  check(
    Effect.gen(function* () {
      const { run, fs, other, calls, pick } = yield* fixture
      assert.equal(yield* run({ op: 'import' }), null)
      assert.equal(yield* run({ op: 'browse' }), '')
      yield* fs.writeFileString(other, '\uFEFF{"bookmarks":{"test":{"frequency":95100000,"mode":1}}}')
      pick.push(other, other)
      assert.deepEqual(yield* run({ op: 'import' }), {
        add: [{ name: 'test', mode: 'WFM', hz: 95100000 }],
        skipped: []
      })
      assert.equal(yield* run({ op: 'browse' }), other)
      assert.deepEqual(calls, [])
    })
  ))
