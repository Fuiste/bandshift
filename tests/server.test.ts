import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { once } from 'node:events'
import { createConnection } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'
import * as Stream from 'effect/Stream'
import { clientLayer, StationClient } from '../src/client.ts'
import { profilePlatform, endpoint } from '../src/protocol.ts'
import { Radio } from '../src/radio.ts'
import { listen } from '../src/server.ts'
import { stationLayer } from '../src/station.ts'

async function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'bandshift-server-'))
  const previous = process.env.BANDSHIFT_HOME
  process.env.BANDSHIFT_HOME = dir
  t.after(() => {
    if (previous === undefined) delete process.env.BANDSHIFT_HOME
    else process.env.BANDSHIFT_HOME = previous
    rmSync(dir, { recursive: true, force: true })
  })
  const ep = await Effect.runPromise(endpoint('fixture').pipe(Effect.provide(profilePlatform)))
  const radio = Layer.succeed(Radio, {
    open: () => Effect.die('unexpected tune'),
    scan: () => Effect.succeed([])
  })
  const station = stationLayer({ dir: ep.dir, exe: '-' }, radio)
  const client = clientLayer('fixture', Effect.die('unexpected launch'))
  return { ep, station, client }
}

test(
  'v1 pipe enforces bearer, route, request id, JSON and body limits',
  { timeout: 5000 },
  async (t) => {
    const { ep, station } = await fixture(t)
    const raw = (path: string, body?: string, id = 'v1', token = ep.key) =>
      Effect.promise(
        () =>
          new Promise<number>((resolve, reject) => {
            const call = request(
              {
                socketPath: ep.socketPath,
                path,
                method: body === undefined ? 'GET' : 'POST',
                agent: false,
                headers: { authorization: 'Bearer ' + token, 'x-request-id': id }
              },
              (response) => {
                response.once('error', reject)
                response.on('end', () => resolve(response.statusCode!))
                response.resume()
              }
            )
            call.once('error', reject)
            call.end(body)
          })
      )
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* listen(ep, station)
          assert.equal(yield* raw('/ready', undefined, 'v1', 'incorrect'), 401)
          assert.equal(yield* raw('/ready'), 200)
          assert.equal(yield* raw('/unknown'), 404)
          assert.equal(yield* raw('/command', '{"op":"status"}', 'bad key'), 400)
          assert.equal(yield* raw('/command', '{'), 400)
          assert.equal(yield* raw('/command', '{"op":"missing"}'), 400)
          assert.equal(yield* raw('/command', '{"op":"status"}' + ' '.repeat(262144)), 400)
          assert.equal(yield* raw('/command', '{"op":"status"}'), 200)
        })
      )
    )
  }
)

test(
  'scoped client sees snapshots and receipts, then releases a live stream on shutdown',
  { timeout: 5000 },
  async (t) => {
    const { ep, station, client } = await fixture(t)
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          // Match the real server, which immediately starts draining on shutdown.
          const ready = yield* Deferred.make<void>()
          const server = yield* Effect.scoped(
            Effect.gen(function* () {
              const stop = yield* listen(ep, station)
              yield* Deferred.succeed(ready, undefined)
              yield* stop
            })
          ).pipe(Effect.forkScoped)
          yield* Deferred.await(ready)
          const api = yield* StationClient
          const first = yield* Deferred.make<void>()
          const changed = yield* Deferred.make<void>()
          const stream = yield* api.events.pipe(
            Stream.runForEach((event) => {
              if (event.type !== 'status') return Effect.void
              return Deferred.succeed(event.state.revision ? changed : first, undefined)
            }),
            Effect.flip,
            Effect.forkScoped
          )
          yield* Deferred.await(first)
          const center = { op: 'center' as const, lat: 40, lon: -75 }
          const response = yield* api.request(center, 'set-center')
          yield* Deferred.await(changed)
          const duplicate = yield* api.request(center, 'set-center')
          assert.equal(duplicate.revision, response.revision)
          const events = yield* api.request({ op: 'events', after: 0 })
          assert.equal(events.events.length, 1)
          const done = yield* api.request({ op: 'shutdown' })
          assert.equal(done.running, false)
          yield* Fiber.join(server)
          assert.match((yield* Fiber.join(stream)).message, /disconnected/)
        })
      ).pipe(Effect.provide(client))
    )
    // Reacquiring the same named pipe verifies the server scope released it.
    await Effect.runPromise(Effect.scoped(listen(ep, station)))
  }
)

test(
  'readiness waits during driver initialization without starting a second station',
  { timeout: 5000 },
  async (t) => {
    const { ep, station, client } = await fixture(t)
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const entered = yield* Deferred.make<void>()
          const slow = Layer.effectDiscard(
            Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.sleep(350)))
          )
          yield* listen(ep, station.pipe(Layer.provide(slow))).pipe(Effect.forkScoped)
          yield* Deferred.await(entered)
          const api = yield* StationClient
          const state = yield* api.request({ op: 'status' })
          assert.equal(state.running, false)
        })
      ).pipe(Effect.provide(client))
    )
  }
)

test(
  'scope shutdown releases a peer stalled before the first request',
  { timeout: 4000 },
  async (t) => {
    const { ep, station } = await fixture(t)
    const closed = Promise.withResolvers<void>()
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* listen(ep, station)
          const peer = createConnection(ep.socketPath)
          peer.once('close', closed.resolve)
          yield* Effect.promise(() => once(peer, 'connect'))
        })
      )
    )
    await closed.promise
  }
)
