import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Effect, Scheduler } from 'effect'
import { defaults } from '../../domain.ts'
import { runConsole } from '../runtime.ts'

test(
  'scoped renderer keeps live data flowing during a pending request and releases resources on interrupt',
  { timeout: 3000 },
  async () => {
    const controller = new AbortController()
    const ready = Promise.withResolvers(),
      planned = Promise.withResolvers(),
      late = Promise.withResolvers()
    const events = []
    let send, receive, current
    const state = { ...defaults, running: true, revision: 1, flights: [], frames: 4 }
    const bridge = {
      subscribe(next) {
        receive = next
        return () => events.push('unsubscribe')
      },
      async request(command) {
        if (command.op === 'status') return state
        if (command.op === 'plan') {
          planned.resolve()
          return late.promise
        }
        events.push(command.op)
      }
    }
    const running = Effect.runPromiseExit(
      runConsole(bridge, (read, dispatch, timers) => {
        send = dispatch
        return {
          update(_old, next) {
            current = next
            if (next.state && !next.busy) ready.resolve()
          },
          execute() {},
          sample(event) {
            events.push(event.type)
          },
          tick() {},
          close() {
            events.push('closed')
          }
        }
      }),
      { signal: controller.signal, scheduler: new Scheduler.MixedScheduler('sync') }
    )
    try {
      await ready.promise
      send({ type: 'adsb' })
      await planned.promise
      receive({ type: 'audio', pcm: new Uint8Array(2) })
      receive({ type: 'spectrum', bins: new Uint8Array(2048), peak: 0 })
      receive({ type: 'status', state: { ...state, frames: 5 } })
      await new Promise((resolve) => setImmediate(resolve))
      assert.equal(current.state.frames, 5)
      assert.ok(current.busy)
    } finally {
      controller.abort()
      await running
    }
    late.resolve({ impacts: [] })
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(events, ['audio', 'spectrum', 'unsubscribe', 'closed'])
  }
)
test(
  'disconnect drops in-flight plans and samples until retry restores a fresh station',
  { timeout: 3000 },
  async () => {
    const controller = new AbortController()
    const settle = () => new Promise((resolve) => setImmediate(resolve))
    const late = Promise.withResolvers()
    const requests = []
    const received = []
    const station = { ...defaults, running: true, revision: 7, flights: [], frames: 0 }
    let send,
      receive,
      current,
      opened = 0,
      closed = 0,
      attempt = 0
    const bridge = {
      subscribe(next) {
        opened++
        receive = next
        return () => {
          closed++
        }
      },
      async request(cmd) {
        requests.push(cmd.op)
        if (cmd.op === 'plan') return late.promise
        if (cmd.op !== 'status') throw Error('Unexpected write')
        attempt++
        if (attempt === 2) throw Error('Unavailable')
        return { ...station, revision: attempt === 1 ? 7 : 1 }
      }
    }
    const running = Effect.runPromiseExit(
      runConsole(bridge, (read, dispatch) => {
        send = dispatch
        current = read
        return {
          update() {},
          execute() {},
          tick() {},
          close() {},
          sample(event) {
            received.push(event.type)
          }
        }
      }),
      { signal: controller.signal, scheduler: new Scheduler.MixedScheduler('sync') }
    )
    try {
      await settle()
      assert.equal(current().state.revision, 7)
      send({ type: 'adsb' })
      await settle()
      assert.ok(current().busy)
      receive({ type: 'error', message: 'Recording limit reached' })
      await settle()
      assert.equal(current().state.revision, 7)
      assert.ok(current().busy)
      receive({ type: 'disconnected', message: 'Station stream timed out' })
      await settle()
      assert.equal(current().busy, false)
      assert.equal(current().state, undefined)
      assert.match(current().offline, /Connection lost.*Station stream timed out/)
      receive({ type: 'audio', pcm: new Uint8Array(4) })
      send({ type: 'retry' })
      await settle()
      assert.equal(current().offline, 'Unavailable')
      send({ type: 'retry' })
      await settle()
      assert.equal(current().offline, undefined)
      assert.equal(current().state.revision, 1)
      late.resolve({ impacts: [], config: station.config, id: 'expired', revision: 7 })
      receive({ type: 'spectrum', bins: new Uint8Array(2048), peak: 0 })
      receive({ type: 'status', state: { ...station, revision: 1, frames: 88 } })
      await settle()
      assert.equal(current().state.frames, 88)
      assert.deepEqual(received, ['spectrum'])
      assert.deepEqual(requests, ['status', 'plan', 'status', 'status'])
    } finally {
      controller.abort()
      await running
    }
    assert.equal(opened, 1)
    assert.equal(closed, 1)
  }
)
