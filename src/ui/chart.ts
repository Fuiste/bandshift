import * as Data from 'effect/Data'
import * as Effect from 'effect/Effect'
import * as FiberHandle from 'effect/FiberHandle'
import type { Center, ChartRequest, ChartResult, Extent } from './cartography.ts'

class ChartError extends Data.TaggedError('ChartError')<{ message: string }> {}
const render = Effect.fn('Chart.render')(function* (center: Center, bounds: Extent) {
  const worker = yield* Effect.acquireRelease(
    Effect.try({
      try: () => new Worker('./atlas.js'),
      catch: () => new ChartError({ message: 'Offline chart could not start' })
    }),
    (w) => Effect.sync(() => w.terminate())
  )
  return yield* Effect.callback<ChartResult, ChartError>((resume) => {
    const failed = () => resume(Effect.fail(new ChartError({ message: 'Offline chart unavailable' })))
    worker.onmessage = (event: MessageEvent<ChartResult | null>) =>
      event.data ? resume(Effect.succeed(event.data)) : failed()
    worker.onmessageerror = worker.onerror = failed
    const request: ChartRequest = { center, bounds }
    worker.postMessage(request)
  })
}, Effect.scoped)

export const makeChartLoader = Effect.fn('Chart.loader')(function* () {
  const run = yield* FiberHandle.makeRuntime<never>()
  return (
    center: Center,
    bounds: Extent,
    onLoad: (result: ChartResult) => void,
    onError: (message: string) => void,
    resizing: boolean
  ) => {
    const job = render(center, bounds)
    run(
      (resizing ? Effect.delay(job, 160) : job).pipe(
        Effect.timeout(12000),
        Effect.match({
          onSuccess: onLoad,
          onFailure: (e) => onError(e._tag === 'TimeoutError' ? 'Offline chart timed out' : e.message)
        })
      )
    )
  }
})
export type ChartLoader = Effect.Success<ReturnType<typeof makeChartLoader>>
