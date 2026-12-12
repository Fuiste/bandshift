import assert from 'node:assert/strict'
import { test } from 'node:test'
import { previewBookmarks } from '../src/import.ts'
import { defaultConfig, defaults, initialBank, type Command } from '../src/domain.ts'
import { makeCli } from '../src/cli.ts'
import { StationClient } from '../src/client.ts'
import { project } from '../src/cli/stream.ts'
import { decodeReplyEffect, type Snapshot, type StationEvent } from '../src/contract.ts'
import { ReviewRequired } from '../src/cli/operations.ts'
import { Effect, Layer, Result, Stdio, Stream, Sink } from 'effect'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { mkdtemp, writeFile, readFile, unlink, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const snapshot: Snapshot = {
  ...defaults,
  revision: 7,
  previous: defaultConfig,
  inputs: { ...defaults.inputs, file: 'demo.uc8', fileHz: 95500000 },
  running: true,
  device: 'demo',
  recording: null,
  error: null,
  sources: [],
  drops: 0,
  frames: 1,
  feed: 'off',
  sensors: [],
  vessels: [],
  flights: [],
  bursts: []
}
function fixture(
  impacts: readonly string[] = [],
  state: Snapshot = snapshot,
  events: readonly StationEvent[] = []
) {
  const calls: Command[] = [],
    profiles: string[] = [],
    chunks: (string | Uint8Array)[] = []
  const client = StationClient.of({
    request: (command) =>
      Effect.suspend(() => {
        calls.push(command)
        return decodeReplyEffect(
          command,
          command.op === 'plan'
            ? { id: 'review', revision: 7, config: { ...defaultConfig, ...command.config }, impacts }
            : state
        ).pipe(Effect.orDie)
      }),
    events: Stream.fromIterable(events)
  })
  const cli = makeCli((profile) => {
    profiles.push(profile)
    return Layer.succeed(StationClient, client)
  })
  const stdio = Stdio.layerTest({
    stdout: () =>
      Sink.forEach((item: string | Uint8Array) =>
        Effect.sync(() => {
          chunks.push(item)
        })
      )
  })
  const run = (...args: string[]) =>
    Effect.runPromise(cli(args).pipe(Effect.provide(stdio), Effect.provide(NodeServices.layer)))
  return { calls, chunks, profiles, run }
}

test('same station and revision serve planned and auto-applied tuning', async () => {
  const f = fixture()
  const profiles = fixture()
  await profiles.run('status')
  await profiles.run('--profile', 'field', 'status')
  await profiles.run('status', '--profile', 'other')
  assert.deepEqual(profiles.profiles, ['home', 'field', 'other'])
  await f.run(
    'tune',
    '94900000',
    '--source',
    'rtl:0',
    '--mode=wfm',
    '--gain',
    'auto',
    '--squelch',
    '-81'
  )
  assert.deepEqual(f.calls, [
    {
      op: 'plan',
      config: { hz: 94900000, job: 'listen', source: 'rtl:0', mode: 'WFM', gain: null, squelch: -81 }
    },
    { op: 'apply', id: 'review', revision: 7 }
  ])
  await f.run('hunt', 'start', '--center', '433920000', '--span', '800000', '--plan')
  assert.deepEqual(f.calls.slice(2), [
    { op: 'plan', config: { job: 'hunt', hz: 433920000, bw: 800000 } }
  ])
})

test('handoff needs a reviewed plan and a revision', async () => {
  const f = fixture(['Stop listening.'])
  await assert.rejects(f.run('flights', 'start'), ReviewRequired)
  assert.deepEqual(JSON.parse(String(f.chunks[0])).impacts, ['Stop listening.'])
  assert.deepEqual(f.calls, [{ op: 'plan', config: { job: 'adsb' } }])
  await assert.rejects(f.run('apply', 'review'))
  await assert.rejects(f.run('apply', 'review', '--revision', '3', '--force'))
  await f.run('apply', 'review', '--revision', '7')
  assert.deepEqual(f.calls.slice(1), [{ op: 'apply', id: 'review', revision: 7 }])
})

test('invalid commands never reach the receiver', async () => {
  const f = fixture()
  for (const command of [
    'tune 094.9',
    'tune 94000000 --mode unknown',
    'stop now',
    'tune 0',
    'start --tuner --direct',
    'inputs set --file demo.uc8',
    'record audio --bad 3'
  ])
    await assert.rejects(f.run(...command.split(' ')))
  await assert.rejects(f.run('status', '--profile', '../admin'))
  await assert.rejects(f.run('station', 'shutdown', '--json', '--json'))
  assert.deepEqual(f.calls, [])
})

test('replay and return plan against the configured input, with no implicit writes', async () => {
  const f = fixture()
  await f.run('replay', '--plan', '--mode', 'am')
  await f.run('return', '--plan')
  assert.deepEqual(f.calls, [
    { op: 'status' },
    { op: 'plan', config: { source: 'file', mode: 'AM', hz: 95500000 } },
    { op: 'status' },
    { op: 'plan', config: defaultConfig }
  ])
})

test('audio and spectrum subscriptions are disjoint and terminate after matching events', async () => {
  const pcm = Buffer.from([10, 0, 255, 7])
  const spectrum = { type: 'spectrum', peak: -21, bins: pcm } as const
  const audio = { type: 'audio', pcm } as const
  assert.equal(project('audio', spectrum), undefined)
  assert.equal(project('flights', audio), undefined)
  assert.deepEqual(project('spectrum', spectrum), { peak: -21, bins: Array.from(pcm) })
  assert.equal(project('audio', audio), pcm)
  const f = fixture([], snapshot, [spectrum, audio, audio, { type: 'error', message: 'detached' }])
  await f.run('audio', 'pipe', '--limit', '1')
  assert.deepEqual(f.chunks, [pcm])
  await assert.rejects(f.run('station', 'watch'), /detached/)
})

test('SBS settings and flight observations do not retune the listening job', async () => {
  const f = fixture()
  await f.run('inputs', 'set', '--sbs', '127.0.0.1:30003')
  await f.run('inputs', 'set', '--sbs', 'off')
  assert.deepEqual(f.calls, [
    { op: 'inputs', sbs: '127.0.0.1:30003' },
    { op: 'inputs', sbs: '' }
  ])
  const state = {
    ...defaults,
    running: true,
    revision: 8,
    device: 'demo',
    recording: null,
    error: null,
    feed: 'connected' as const,
    sources: [],
    bursts: [],
    sensors: [],
    vessels: [],
    drops: 0,
    frames: 0,
    flights: [{ hex: 'ABC123', origin: 'sbs' as const, seen: 1 }]
  }
  assert.equal(state.config.job, 'listen')
  const list = fixture([], state)
  await list.run('flights', 'list')
  assert.deepEqual(list.calls, [{ op: 'status' }])
  assert.deepEqual(JSON.parse(String(list.chunks[0])), state.flights)
  assert.deepEqual(project('flights', { type: 'status', state }), state.flights)
})

test('explicit import path previews before any bank mutation and never edits the input', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'bandshift-cli-'))
  const path = join(dir, 'frequency_manager_config.json')
  const data = JSON.stringify({ bookmarks: { sample: { frequency: 144300000, mode: 0 } } })
  await writeFile(path, data)
  try {
    const f = fixture()
    await f.run('memory', 'import', path)
    assert.deepEqual(f.calls, [{ op: 'status' }])
    await f.run('memory', 'import', path, '--merge')
    assert.deepEqual(f.calls.at(-1), {
      op: 'bank',
      revision: 7,
      bank: [...initialBank, { name: 'sample', hz: 144300000, mode: 'NFM' }]
    })
    assert.equal(await readFile(path, 'utf8'), data)
  } finally {
    await unlink(path)
    await rmdir(dir)
  }
})

test('SDR++ import supports legacy lists, frequency manager files and exported groups', () => {
  const bookmarks = {
    local: { frequency: 93900000, mode: 1 },
    maritime: { frequency: 161975000, mode: 0 },
    ssb: { frequency: 14230000, mode: 4 }
  }
  const parseBookmarks = (input: unknown) => Result.getOrThrow(previewBookmarks(input, [])).add
  const exported = parseBookmarks({ bookmarks })
  assert.deepEqual(
    exported.map((x) => x.mode),
    ['WFM', 'NFM', 'USB']
  )
  assert.deepEqual(parseBookmarks({ lists: { test: bookmarks } }), exported)
  assert.deepEqual(parseBookmarks({ lists: { test: { bookmarks } } }), exported)
  const malformed = previewBookmarks({}, [])
  assert.ok(Result.isFailure(malformed))
  assert.match(malformed.failure.message, /Missing/)
})

test('a merge preserves local memories and previews skipped, duplicate and unsupported entries', () => {
  const before = structuredClone(initialBank)
  const data = {
    bookmarks: {
      kexp: { frequency: 100100000, mode: 1 },
      duplicate: { frequency: 94900000, mode: 1 },
      unsupported: { frequency: 144000000, mode: 3 },
      malformed: { frequency: -1, mode: 0 },
      cw: { frequency: 7030000, mode: 5 },
      repeat: { frequency: 7030000, mode: 5 }
    }
  }
  const preview = Result.getOrThrow(previewBookmarks(data, initialBank))
  assert.deepEqual(preview.add, [{ name: 'cw', hz: 7030000, mode: 'CW' }])
  assert.deepEqual(
    preview.skipped.map((x) => x.reason),
    [
      'duplicate name',
      'duplicate frequency and mode',
      'unsupported mode',
      'invalid frequency',
      'duplicate frequency and mode'
    ]
  )
  assert.deepEqual(Result.getOrThrow(previewBookmarks(data, [...before, ...preview.add])).add, [])
  assert.deepEqual(initialBank, before)
})
