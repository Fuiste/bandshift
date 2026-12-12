import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import * as Console from 'effect/Console'
import * as Effect from 'effect/Effect'
import * as Stdio from 'effect/Stdio'
import * as CliError from 'effect/cli/CliError'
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
