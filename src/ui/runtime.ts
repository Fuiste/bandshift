import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as FiberHandle from 'effect/FiberHandle'
import * as FiberSet from 'effect/FiberSet'
import * as Queue from 'effect/Queue'
import type { Bridge, DesktopEvent } from '../bridge.ts'
import type { Message } from './messages.ts'
import { initial, reduce, type Local, type Model } from './program.ts'
import { makeChartLoader, type ChartLoader } from './chart.ts'
import { request } from './requests.ts'

export type Sample = Extract<DesktopEvent, { type: 'audio' | 'spectrum' }>
export type Dispatch = (msg: Message) => void
export type Timers = {
  afterDownload: (release: () => void) => void
  notice: (f: () => void) => void
  resize: (f: () => void) => void
}
type Surface = {
  update: (previous: Model, next: Model, telemetry: boolean) => void
  execute: (cmd: Local) => void
  sample: (event: Sample) => void
  tick: () => void
  close: () => void
}
export type Mount = (
  read: () => Model,
  dispatch: Dispatch,
  timers: Timers,
  loadChart: ChartLoader
) => Surface

// Each timer owns one scoped fiber. A newer call interrupts the old sleep.
const timer = Effect.fn('Renderer.timer')(function* (ms: number) {
  const run = yield* FiberHandle.makeRuntime<never>()
  return (callback: () => void) => {
    run(Effect.delay(Effect.sync(callback), ms))
  }
})

export const runConsole = (bridge: Bridge, mount: Mount) =>
  Effect.scoped(
    Effect.gen(function* () {
      const inbox = yield* Effect.acquireRelease(Queue.unbounded<Message>(), Queue.shutdown)
      const dispatch: Dispatch = (msg) => {
        Queue.offerUnsafe(inbox, msg)
      }
      let model = initial
      const downloads = yield* FiberSet.makeRuntime()
      const timers: Timers = {
        afterDownload(release) {
          downloads(Effect.sleep(30000).pipe(Effect.ensuring(Effect.sync(release))))
        },
        notice: yield* timer(2300),
        resize: yield* timer(80)
      }
      const loadChart = yield* makeChartLoader()
      const surface = yield* Effect.acquireRelease(
        Effect.sync(() => mount(() => model, dispatch, timers, loadChart)),
        (ui) => Effect.sync(ui.close)
      )
      // PCM and FFT frames feed bounded buffers directly. Only controls and station
      // metadata enter the mailbox, so rendering never waits behind sample traffic.
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          bridge.subscribe((event) => {
            if (event.type === 'audio' || event.type === 'spectrum') {
              if (model.state?.running && model.state.config.job === 'listen') surface.sample(event)
            } else dispatch(event)
          })
        ),
        (unsubscribe) => Effect.sync(unsubscribe)
      )
      const tune = yield* timer(80)
      const active = yield* FiberHandle.make<void, never>()
      yield* Effect.forkScoped(
        Effect.forever(Effect.sleep(200).pipe(Effect.andThen(Effect.sync(surface.tick))))
      )
      dispatch({ type: 'retry' })
      while (true) {
        const msg = yield* Queue.take(inbox)
        const now = yield* Clock.currentTimeMillis
        const previous = model
        const [next, ...commands] = reduce(previous, msg, now)
        model = next
        if (previous.busy && !next.busy) yield* FiberHandle.clear(active)
        if (previous !== next) surface.update(previous, next, msg.type === 'status')
        for (const cmd of commands) {
          if (cmd.kind === 'debounce') {
            tune(() => dispatch({ type: 'tunePending' }))
          } else if (cmd.kind === 'request') {
            const reply = request(bridge, cmd.request, dispatch).pipe(
              Effect.match({
                onSuccess: (result) => dispatch({ type: 'reply', id: cmd.id, result }),
                onFailure: (error) =>
                  dispatch({
                    type: 'reply',
                    id: cmd.id,
                    result: { kind: 'failed', message: error.message }
                  })
              })
            )
            yield* FiberHandle.run(active, reply)
          } else {
            const error = yield* Effect.try({
              try: () => surface.execute(cmd),
              catch: (cause) => (cause instanceof Error ? cause.message : String(cause))
            }).pipe(Effect.result)
            if (error._tag === 'Failure') {
              dispatch({ type: 'failed', message: error.failure })
              break
            }
          }
        }
      }
    })
  )
