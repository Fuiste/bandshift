import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  defaults,
  admissible,
  fits,
  plan,
  parseCommand,
  transition,
  evolve,
  rate
} from '../src/domain.ts'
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
test('strict wire boundary', () => {
  assert.throws(() => parseCommand({ op: 'plan', config: { hz: 1.2 } }))
  assert.throws(() => parseCommand({ op: 'apply', id: 'x', unsafe: true }))
  assert.throws(() => parseCommand({ op: 'raw' }))
  assert.deepEqual(parseCommand({ op: 'plan', config: { gain: null } }), {
    op: 'plan',
    config: { gain: null }
  })
})
