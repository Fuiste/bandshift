import { randomUUID } from 'node:crypto'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Queue from 'effect/Queue'
import * as Ref from 'effect/Ref'
import type { Reply } from './contract.ts'
import { decodeCommand, type Command, type Flight } from './domain.ts'
import { failure, fault, type Fault } from './fault.ts'
import type { FeedState } from './feed.ts'
import type { Sample } from './signal.ts'

type Request = {
  readonly kind: 'request'
  readonly command: Command
  readonly key: string
  readonly ack: Deferred.Deferred<Reply<Command>, Fault>
}
export type Notice =
  | { readonly kind: 'sample'; readonly epoch: number; readonly sample: Sample }
  | { readonly kind: 'loss'; readonly epoch: number; readonly message: string }
  | { readonly kind: 'feed'; readonly epoch: number; readonly state: FeedState }
  | { readonly kind: 'flight'; readonly epoch: number; readonly report: Omit<Flight, 'seen'> }

type Handlers<R> = {
  readonly command: (command: Command, key: string) => Effect.Effect<Reply<Command>, Fault, R>
  readonly notice: (notice: Notice) => Effect.Effect<void, Fault>
  readonly warn: (message: string) => Effect.Effect<void>
}

// Reserve space for loss/close notifications even when telemetry is saturated.
// Dropping raw samples would silently damage a capture, so tell the producer
// to end the session instead. Only synchronous driver callbacks use offerUnsafe.
const commandLimit = 256
const sampleLimit = 512
export const makeMailbox = Effect.fn('Station.mailbox')(function* () {
  const inbox = yield* Effect.acquireRelease(Queue.bounded<Request | Notice>(1024), Queue.shutdown)
  const shutdown = yield* Deferred.make<void>()
  const terminated = yield* Deferred.make<void>()
  const drops = yield* Ref.make(0)
  const drop = Ref.update(drops, (n) => n + 1)
  const closing = failure('command', 'Station closing')
  const stopped = Deferred.await(terminated).pipe(Effect.andThen(Effect.fail(closing)))

  const submit = Effect.fn('Station.submit')(function* (input: unknown, key?: string) {
    const command = yield* decodeCommand(input).pipe(Effect.mapError(fault('command')))
    const ack = yield* Deferred.make<Reply<Command>, Fault>()
    if ((yield* Deferred.isDone(shutdown)) || (yield* Deferred.isDone(terminated)))
      return yield* closing
    if ((yield* Queue.size(inbox)) >= commandLimit) return yield* failure('command', 'Station busy')
    yield* Queue.offer(inbox, { kind: 'request', command, key: key ?? randomUUID(), ack })
    return yield* Effect.raceFirst(Deferred.await(ack), stopped)
  })
  function execute<C extends Command>(input: C, key?: string): Effect.Effect<Reply<C>, Fault>
  function execute(input: unknown, key?: string): Effect.Effect<Reply<Command>, Fault>
  function execute(input: unknown, key?: string) {
    return submit(input, key)
  }

  // A request owns only the wait for its reply. The station owns the work,
  // including completing a retune after the requesting client disappears.
  const run = <R>({ command, notice, warn }: Handlers<R>) =>
    Queue.take(inbox).pipe(
      Effect.flatMap(
        Effect.fnUntraced(function* (event) {
          if (event.kind !== 'request') return yield* notice(event)
          if (yield* Deferred.isDone(shutdown)) {
            yield* Deferred.fail(event.ack, closing)
            return
          }
          const result = yield* Effect.exit(command(event.command, event.key))
          yield* Deferred.done(event.ack, result)
        })
      ),
      Effect.catch((e) => warn(e.message)),
      Effect.forever,
      Effect.ensuring(Deferred.succeed(terminated, undefined)),
      Effect.forkScoped
    )
  return {
    run,
    execute,
    drops: Ref.get(drops),
    drop,
    reset: Ref.set(drops, 0),
    close: Deferred.succeed(shutdown, undefined),
    shutdown: Deferred.await(shutdown),
    offerUnsafe: (event: Exclude<Notice, { kind: 'flight' }>) =>
      (event.kind !== 'sample' || Queue.sizeUnsafe(inbox) < sampleLimit) &&
      Queue.offerUnsafe(inbox, event),
    report: (epoch: number, report: Omit<Flight, 'seen'>) =>
      Queue.sizeUnsafe(inbox) < commandLimit
        ? Queue.offer(inbox, { kind: 'flight', epoch, report }).pipe(Effect.asVoid)
        : drop
  }
})
