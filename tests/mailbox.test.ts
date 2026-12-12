import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import { makeMailbox } from '../src/mailbox.ts'

test(
  'an overloaded mailbox still admits a loss notice and reports discarded flight updates',
  { timeout: 2000 },
  () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const inbox = yield* makeMailbox()
          const audio = {
            kind: 'sample',
            epoch: 1,
            sample: { type: 'audio', pcm: Buffer.alloc(2) }
          } as const
          let accepted = 0
          while (inbox.offerUnsafe(audio)) accepted++
          assert.ok(accepted > 0)
          yield* inbox.report(1, { hex: 'FFFFFF' })
          assert.equal(yield* inbox.drops, 1)
          assert.equal((yield* Effect.flip(inbox.execute({ op: 'status' }))).message, 'Station busy')
          assert.ok(inbox.offerUnsafe({ kind: 'loss', epoch: 1, message: 'unplugged' }))

          const lost = yield* Deferred.make<void>()
          let received = 0
          yield* inbox.run({
            command: () => Effect.die('unexpected command'),
            notice: (event) =>
              event.kind === 'loss'
                ? Deferred.succeed(lost, undefined).pipe(Effect.asVoid)
                : Effect.sync(() => {
                    received++
                  }),
            warn: Effect.die
          })
          yield* Deferred.await(lost)
          assert.equal(received, accepted)
          yield* inbox.reset
          assert.equal(yield* inbox.drops, 0)
          yield* inbox.close
          assert.equal((yield* Effect.flip(inbox.execute({ op: 'status' }))).message, 'Station closing')
        })
      )
    )
)
