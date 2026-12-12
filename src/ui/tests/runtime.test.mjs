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
