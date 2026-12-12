import * as Data from 'effect/Data'
import * as Effect from 'effect/Effect'

export type Area = 'command' | 'driver' | 'storage' | 'feed' | 'capture'

export class Fault extends Data.TaggedError('StationFault')<{
  readonly area: Area
  readonly message: string
}> {}

export const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))
export const failure = (area: Area, message: string) => new Fault({ area, message })
export const fault = (area: Area) => (error: unknown) =>
  error instanceof Fault ? error : failure(area, reason(error))

// Only for synchronous foreign interfaces which can throw (e.g. SQLite).
export const attempt = <A>(area: Area, run: () => A) => Effect.try({ try: run, catch: fault(area) })
