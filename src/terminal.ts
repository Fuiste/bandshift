import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, Stdio } from 'effect'
import { CliError } from 'effect/cli'
import { run } from './cli.ts'

const main = Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args
  const machine = args.includes('--json') || args.includes('--ndjson')
  yield* run(args).pipe(
    Effect.tapError((e) => {
      const message =
        CliError.isCliError(e) && e._tag === 'ShowHelp'
          ? e.errors.map((issue) => issue.message).join('\n')
          : e instanceof Error
            ? e.message
            : String(e)
      return message
        ? Console.error(machine ? JSON.stringify({ error: message }) : message)
        : Effect.void
    })
  )
})
NodeRuntime.runMain(main.pipe(Effect.provide(NodeServices.layer)), { disableErrorReporting: true })
