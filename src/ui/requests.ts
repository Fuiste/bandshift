import * as Data from 'effect/Data'
import * as Effect from 'effect/Effect'
import type { Bridge, DesktopCommand } from '../bridge.ts'
import type { Request } from './program.ts'
import type { Result } from './messages.ts'
import type { Control } from '../contract.ts'

export class StationFailure extends Data.TaggedError('StationFailure')<{ message: string }> {}

export const request = (
  bridge: Bridge,
  work: Request,
  progress: (event: Control) => void
): Effect.Effect<Result, StationFailure> => {
  const ask = <C extends DesktopCommand>(command: C) =>
    Effect.tryPromise({
      try: () => bridge.request(command),
      catch: (error) =>
        new StationFailure({ message: error instanceof Error ? error.message : String(error) })
    })
  return Effect.gen(function* () {
    switch (work.kind) {
      case 'station':
        return {
          kind: 'snapshot',
          state: yield* ask(work.input),
          notice: work.notice,
          then: work.then
        } as const
      case 'plan':
        return {
          kind: 'planned',
          plan: yield* ask({ op: 'plan', config: work.config }),
          destination: work.destination
        } as const
      case 'apply':
        return {
          kind: 'applied',
          state: yield* ask({ op: 'apply', id: work.plan.id, revision: work.plan.revision }),
          destination: work.destination
        } as const
      case 'import':
        return { kind: 'bookmarks', incoming: yield* ask({ op: 'import' }) } as const
      case 'browse':
        return { kind: 'file', path: yield* ask({ op: 'browse' }) } as const
      case 'preview':
        return {
          kind: 'audio',
          entry: work.entry,
          wav: yield* ask({ op: 'preview', id: work.entry.id })
        } as const
      case 'reveal':
        yield* ask({ op: 'reveal', id: work.id })
        return { kind: 'done' } as const
      case 'replay': {
        const { file, hz, mode } = work.entry
        if (work.stopFile) progress({ type: 'status', state: yield* ask({ op: 'stop' }) })
        if (work.changeInput)
          progress({ type: 'status', state: yield* ask({ op: 'inputs', file, fileHz: hz }) })
        const job = mode === 'IQ' ? 'hunt' : mode === 'ADSB' ? 'adsb' : 'listen'
        return {
          kind: 'planned',
          plan: yield* ask({ op: 'plan', config: { source: 'file', job, mode, hz } })
        } as const
      }
    }
  })
}
