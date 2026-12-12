import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  defaults,
  admissible,
  fits,
  plan,
  decodeCommand,
  transition,
  evolve,
  rate
} from '../src/domain.ts'
import * as Effect from 'effect/Effect'
import { decodeReplyEffect } from '../src/contract.ts'
import type { State } from '../src/domain.ts'
const state: State = {
  ...defaults,
  running: true,
  revision: 1,
  error: null,
  frames: 0,
  device: null,
  drops: 0,
  bursts: [],
  flights: [],
  recording: null,
  sources: [
    {
      id: 'demo',
      name: 'bench',
      driver: 'bench',
      min: 1,
      max: 1750000000,
      available: true,
      hf: true,
      model: 'bench',
      type: 'test',
      rate
    }
  ]
}
test('coexistence is intersection of all valid center intervals', () => {
  for (let l = 0; l < 8; l++)
    for (let h = l; h <= 9; h++)
      for (let u = 1; u < 6; u++) {
        const ranges = [
          [l, h],
          [4, 6]
        ] as const
        const [x, y] = admissible(ranges, u, [0, 10])
        const valid = Array.from({ length: 11 }, (_, i) => i).filter((i) =>
          ranges.every(([lo, hi]) => i - u <= lo && i + u >= hi)
        )
        assert.equal(fits(ranges, u, [0, 10]), valid.length > 0)
        if (valid.length) assert.deepEqual([x, y], [valid[0], valid.at(-1)])
      }
  assert.ok(
    !fits(
      [
        [94900000, 94900000],
        [1090000000, 1090000000]
      ],
      1200000,
      [0, 1750000000]
    )
  )
})
test('job changes demand consent and restore all previous settings', () => {
  const before = structuredClone(state)
  const result = plan(state, { job: 'adsb' }, 'id')
  assert.equal(result._tag, 'Consent')
  if (result._tag !== 'Consent') throw Error()
  assert.equal(result.plan.config.hz, 1090000000)
  const air = evolve(defaults, transition(state, result.plan.config))
  assert.deepEqual(air.previous, state.config)
  assert.deepEqual(evolve(air, transition(air, air.previous!)), defaults)
  assert.deepEqual(state, before)
})
test('active captures prevent implicit interruption', () => {
  assert.equal(
    plan({ ...state, recording: { kind: 'audio', started: 1 } }, { hz: 97000000 }, 'n')._tag,
    'Consent'
  )
  assert.equal(plan(state, { hz: 97000000 }, 'n')._tag, 'Ready')
  assert.equal(plan(state, { hz: 2e9 }, 'n')._tag, 'Rejected')
  assert.equal(plan(state, { bw: 1000 }, 'n')._tag, 'Rejected')
})
test('strict wire boundary', () =>
  Effect.runPromise(
    Effect.gen(function* () {
      for (const cmd of [
        { op: 'plan', config: { hz: 1.2 } },
        { op: 'apply', id: 'x', unsafe: true },
        { op: 'raw' }
      ]) {
        assert.ok(yield* Effect.isFailure(decodeCommand(cmd)))
      }
      const auto = { op: 'plan', config: { gain: null } }
      assert.deepEqual(yield* decodeCommand(auto), auto)
    })
  ))

test('reply decoders validate event patches and nested telemetry for the requested operation', () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const snapshot = { ...state, feed: 'connected', sensors: [], vessels: [] }
      const events = {
        revision: 1,
        next: 1,
        hasMore: false,
        gap: false,
        events: [{ seq: 1, at: '2026-12-12T00:00:00Z', kind: 'bank', patch: { bank: state.bank } }]
      }
      const status = { op: 'status' } as const
      const history = { op: 'events', after: 0 } as const
      assert.deepEqual(yield* decodeReplyEffect(status, snapshot), snapshot)
      assert.deepEqual(yield* decodeReplyEffect(history, events), events)
      assert.ok(yield* Effect.isFailure(decodeReplyEffect(history, snapshot)))
      assert.ok(
        yield* Effect.isFailure(
          decodeReplyEffect(status, { ...snapshot, flights: [{ hex: 17, seen: 0 }] })
        )
      )
      assert.ok(
        yield* Effect.isFailure(
          decodeReplyEffect(history, {
            ...events,
            events: [{ ...events.events[0], patch: { config: { ...state.config, hz: 0 } } }]
          })
        )
      )
    })
  ))
