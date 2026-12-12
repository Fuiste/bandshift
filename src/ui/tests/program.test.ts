import { test } from 'node:test'
import assert from 'node:assert/strict'
import { defaults, type Plan } from '../../domain.ts'
import type { Snapshot } from '../../contract.ts'
import { button, submit } from '../messages.ts'
import { initial, reduce, type Model } from '../program.ts'

const state: Snapshot = {
  ...defaults,
  revision: 7,
  running: true,
  device: null,
  recording: null,
  sources: [],
  error: null,
  flights: [],
  bursts: [],
  drops: 0,
  frames: 0,
  feed: 'off',
  sensors: [],
  vessels: []
}
const model: Model = { ...initial, state }
const plan: Plan = {
  config: { ...state.config, hz: 1090000000, mode: 'ADSB', job: 'adsb' },
  id: 'test',
  revision: 7,
  impacts: ['Stop listening.']
}

test('form decoding fixes units and drops unknown actions and injection fields', () => {
  const data = new FormData()
  data.set('freq', '103.52391')
  data.set('mode', 'AM')
  data.set('source', 'file')
  assert.deepEqual(submit('tune', data), { type: 'manual', value: { hz: 103523910, mode: 'AM' } })
  data.set('mode', 'ADSB')
  assert.equal(submit('memory', data), undefined)
  assert.equal(button('toggle', 'source'), undefined)
  assert.equal(button('page', '10'), undefined)
  assert.equal(button('shutdown'), undefined)
})

test('a retune with impacts stays pending until acceptance, without blocking telemetry', () => {
  const [waiting, req] = reduce(model, { type: 'adsb' }, 0)
  assert.equal(req?.kind, 'request')
  const [fresh] = reduce(waiting, { type: 'status', state: { ...state, frames: 10 } }, 0)
  assert.equal(fresh.state?.frames, 10)
  const [confirm, cmd] = reduce(
    fresh,
    { type: 'reply', id: waiting.serial, result: { kind: 'planned', plan } },
    0
  )
  assert.equal(cmd, undefined)
  assert.equal(confirm.dialog?.kind, 'handoff')
  const [closed] = reduce(confirm, { type: 'close' }, 0)
  assert.equal(closed.state?.config.job, 'listen')
  assert.equal(reduce(closed, { type: 'accept' }, 0).length, 1)
  const [applying, apply] = reduce(confirm, { type: 'accept' }, 0)
  assert.ok(apply?.kind === 'request' && apply.request.kind === 'apply')
  assert.equal(apply.request.plan, plan)
  const [applied] = reduce(
    applying,
    {
      type: 'reply',
      id: applying.serial,
      result: { kind: 'applied', state: { ...state, revision: 8, config: plan.config } }
    },
    0
  )
  assert.equal(applied.view.page, 1)
  assert.equal(applied.dialog, undefined)
  assert.equal(reduce(applied, { type: 'status', state }, 0)[0], applied)
})

test('dial input accumulates around an outstanding tuning target and stops on disconnect', () => {
  const [one] = reduce(model, { type: 'stepBy', value: 1 }, 0)
  const [pending, req] = reduce(one, { type: 'tunePending' }, 80)
  assert.ok(req?.kind === 'request' && req.request.kind === 'plan')
  assert.equal(req.request.config.hz, state.config.hz + state.config.step)
  const [two] = reduce(pending, { type: 'stepBy', value: 2 }, 90)
  assert.equal(two.pending, state.config.hz + 3 * state.config.step)
  assert.equal(reduce(two, { type: 'tunePending' }, 180)[0], two)
  const [lost] = reduce(two, { type: 'error', message: 'Station disconnected' }, 190)
  assert.equal(lost.pending, undefined)
  assert.equal(lost.state, undefined)
  const [retry] = reduce(lost, { type: 'retry' }, 200)
  assert.equal(
    reduce(retry, { type: 'reply', id: pending.serial, result: { kind: 'planned', plan } }, 201)[0],
    retry
  )
})

test('a note remembers the channel shown when its dialog opened', () => {
  const [note] = reduce(model, { type: 'dialog', value: 'note' }, 0)
  const [changed] = reduce(
    note,
    { type: 'status', state: { ...state, revision: 8, config: plan.config } },
    1
  )
  const [, cmd] = reduce(changed, { type: 'note', value: { name: 'x', detail: 'y' } }, 2)
  assert.ok(cmd?.kind === 'request' && cmd.request.kind === 'station' && cmd.request.input.op === 'pin')
  assert.equal(cmd.request.input.hz, state.config.hz)
  assert.equal(cmd.request.input.mode, state.config.mode)
})
