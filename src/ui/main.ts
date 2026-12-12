import * as Effect from 'effect/Effect'
import * as Scheduler from 'effect/Scheduler'
import { runConsole } from './runtime.ts'
import { mount } from './surface.ts'

const lifetime = new AbortController()
window.addEventListener('pagehide', () => lifetime.abort(), { once: true })
// Resume the control mailbox on a microtask before the next input event.
Effect.runFork(runConsole(window.bandshift, mount), {
  signal: lifetime.signal,
  scheduler: new Scheduler.MixedScheduler('sync')
})
