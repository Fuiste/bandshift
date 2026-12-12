import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import * as NodeChildProcessSpawner from '@effect/platform-node/NodeChildProcessSpawner'
import * as NodeHttpClient from '@effect/platform-node/NodeHttpClient'
import * as Context from 'effect/Context'
import * as Data from 'effect/Data'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Predicate from 'effect/Predicate'
import * as Schedule from 'effect/Schedule'
import * as Semaphore from 'effect/Semaphore'
import * as Stream from 'effect/Stream'
import * as HttpClient from 'effect/http/HttpClient'
import * as Request from 'effect/http/HttpClientRequest'
import type * as HttpClientResponse from 'effect/http/HttpClientResponse'
import * as ChildProcess from 'effect/process/ChildProcess'
import { decodeReplyEffect, type Reply, type StationEvent } from './contract.ts'
import type { Command } from './domain.ts'
import { apiVersion, endpoint, profilePlatform, unpack } from './protocol.ts'

export type { StationEvent } from './contract.ts'

export class ClientError extends Data.TaggedError('ClientError')<{ message: string }> {}
export class StationClient extends Context.Service<
  StationClient,
  {
    readonly request: <C extends Command>(
      command: C,
      id?: string
    ) => Effect.Effect<Reply<C>, ClientError>
    readonly events: Stream.Stream<StationEvent, ClientError>
  }
>()('bandshift/StationClient') {}

const failure = (message: string) => new ClientError({ message })
const clientError = (cause: unknown) =>
  cause instanceof ClientError ? cause : failure(cause instanceof Error ? cause.message : String(cause))
const timeout = (duration: number) =>
  Effect.timeoutOrElse({
    duration,
    orElse: () => Effect.fail(failure('Station request timed out'))
  })

// The station lives across CLI invocations. Unref explicitly transfers it
// out of the short-lived spawner scope once the child has started.
const launch = (profile: string) =>
  Effect.gen(function* () {
    const child = yield* ChildProcess.make(process.execPath, [join(__dirname, 'daemon.cjs'), profile], {
      env: { ELECTRON_RUN_AS_NODE: '1' },
      extendEnv: true,
      detached: true,
      windowsHide: true,
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'ignore'
    })
    yield* child.unref
  }).pipe(
    Effect.scoped,
    Effect.provide(NodeChildProcessSpawner.layer.pipe(Layer.provide(profilePlatform))),
    Effect.mapError(clientError)
  )

const check = Effect.fn('StationClient.check')(function* (
  response: HttpClientResponse.HttpClientResponse
) {
  if (response.status === 200) return response
  const value = yield* response.json
  return yield* Effect.fail(
    failure(
      Predicate.hasProperty(value, 'error') && typeof value.error === 'string'
        ? value.error
        : 'Station unavailable'
    )
  )
})

const missing = (error: unknown) =>
  error instanceof Error &&
  Predicate.hasProperty(error.cause, 'code') &&
  ['ENOENT', 'ECONNREFUSED', 'EPIPE', 'ECONNRESET'].includes(String(error.cause.code))

class Starting extends Data.TaggedError('Starting') {}

// Local starts usually finish in the first quarter second. Poll more
// gently while a slower driver enumerates devices.
const startup = Schedule.forever.pipe(
  Schedule.addDelay(({ elapsed }) => Effect.succeed(elapsed < 250 ? 10 : 80)),
  Schedule.upTo({ duration: '8 seconds' })
)

const makeClient = (key: string, start: Effect.Effect<void, ClientError>) =>
  Effect.gen(function* () {
    const http = (yield* HttpClient.HttpClient).pipe(
      HttpClient.mapRequest((request) =>
        request.pipe(Request.prependUrl('http://localhost'), Request.bearerToken(key))
      ),
      HttpClient.withScope
    )
    const ready = Effect.gen(function* () {
      const response = yield* http.get('/ready')
      // The pipe is reserved before the station opens its store and drivers.
      if (response.status === 503) return yield* Effect.fail(new Starting())
      yield* check(response)
      const hello = yield* response.json
      if (!Predicate.hasProperty(hello, 'version') || hello.version !== apiVersion)
        return yield* Effect.fail(failure('Incompatible station. Stop the previous version first.'))
    }).pipe(Effect.scoped, timeout(900))
    const gate = yield* Semaphore.make(1)
    const unavailable = (error: unknown) => error instanceof Starting || missing(error)
    const wait = ready.pipe(
      Effect.retry({ schedule: startup, while: unavailable }),
      Effect.catchIf(unavailable, () =>
        Effect.fail(
          failure('Station start failed. Run bandshift serve in a terminal to inspect startup.')
        )
      ),
      Effect.mapError(clientError)
    )
    const ensure = ready.pipe(
      Effect.catchIf(missing, () => Effect.andThen(start, wait)),
      Effect.catchTag('Starting', () => wait),
      Effect.mapError(clientError),
      gate.withPermit
    )
    function request<C extends Command>(command: C, id?: string): Effect.Effect<Reply<C>, ClientError> {
      return Effect.gen(function* () {
        if (command.op !== 'shutdown') yield* ensure
        const requestId = id ?? (command.op === 'apply' ? 'apply-' + command.id : randomUUID())
        const body = yield* Request.post('/command', { headers: { 'x-request-id': requestId } }).pipe(
          Request.bodyJson(command)
        )
        const response = yield* http.execute(body).pipe(Effect.flatMap(check))
        const value = yield* response.json
        return yield* decodeReplyEffect(command, value)
      }).pipe(Effect.scoped, timeout(30000), Effect.mapError(clientError))
    }
    const events = Stream.unwrap(
      Effect.gen(function* () {
        yield* ensure
        // A finished subscription can outlive the listener during shutdown.
        // A reconnect must not send /ready back down that draining pipe.
        const response = yield* http
          .get('/stream', { headers: { connection: 'close' } })
          .pipe(Effect.flatMap(check), timeout(30000))
        const push = unpack()
        const disconnected = failure('Station disconnected')
        return response.stream.pipe(
          Stream.mapError(() => disconnected),
          Stream.timeoutOrElse({
            duration: 30000,
            orElse: () => Stream.fail(failure('Station stream timed out'))
          }),
          Stream.mapEffect((chunk) => Effect.try({ try: () => push(chunk), catch: clientError })),
          Stream.flattenIterable,
          Stream.concat(Stream.fail(disconnected))
        )
      })
    ).pipe(Stream.mapError(clientError))
    return StationClient.of({ request, events })
  })

export const clientLayer = (
  profile: string,
  start = launch(profile)
): Layer.Layer<StationClient, ClientError> =>
  Layer.unwrap(
    endpoint(profile).pipe(
      Effect.mapError(clientError),
      Effect.map(({ key, socketPath }) =>
        Layer.effect(StationClient, makeClient(key, start)).pipe(
          Layer.provide(NodeHttpClient.layerNodeHttpOptions({ socketPath, keepAlive: true }))
        )
      )
    )
  ).pipe(Layer.provide(profilePlatform))
