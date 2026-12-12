import { createServer } from 'node:http'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import * as ByteSize from 'effect/ByteSize'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Queue from 'effect/Queue'
import * as Ref from 'effect/Ref'
import * as Schedule from 'effect/Schedule'
import * as Stream from 'effect/Stream'
import * as HttpIncomingMessage from 'effect/http/HttpIncomingMessage'
import * as HttpRouter from 'effect/http/HttpRouter'
import * as HttpServerRequest from 'effect/http/HttpServerRequest'
import * as Response from 'effect/http/HttpServerResponse'
import { apiVersion, endpoint, pack, profilePlatform, type Endpoint } from './protocol.ts'
import { Station, stationLayer } from './station.ts'

export const workerPath = () =>
  join(
    process.versions.electron && __dirname.includes('app.asar') ? join(__dirname, '../..') : __dirname,
    'bin',
    'bandshift-dsp.exe'
  )

const reject = (status: number, message: string) =>
  Response.jsonUnsafe({ error: message.slice(0, 1000) }, { status })

type Receiver = {
  readonly frames: Queue.Queue<Buffer>
  readonly bytes: Ref.Ref<number>
}

const messages = Effect.fn('StationServer.messages')(function* (station: typeof Station.Service) {
  const receivers = yield* Ref.make<readonly Receiver[]>([])
  const detach = (receiver: Receiver) =>
    Ref.update(receivers, (peers) => peers.filter((peer) => peer !== receiver)).pipe(
      Effect.andThen(Queue.shutdown(receiver.frames))
    )

  // Encode once per broadcast. A slow listener can lose samples without
  // stalling the tuner. Disconnect it if it would miss a control message.
  yield* station.events.pipe(
    Stream.runForEach((event) =>
      Effect.gen(function* () {
        const peers = yield* Ref.get(receivers)
        if (peers.length === 0) return
        const data = pack(event)
        for (const peer of peers) {
          if ((yield* Ref.get(peer.bytes)) < 512 * 1024 && !(yield* Queue.isFull(peer.frames))) {
            yield* Ref.update(peer.bytes, (n) => n + data.length)
            yield* Queue.offer(peer.frames, data)
          } else {
            yield* station.drop
            if (event.type === 'status' || event.type === 'error') yield* detach(peer)
          }
        }
      })
    ),
    Effect.forkScoped({ startImmediately: true })
  )

  yield* Ref.get(receivers).pipe(
    Effect.flatMap((peers) => (peers.length ? station.broadcast : Effect.void)),
    Effect.repeat(Schedule.spaced(1000)),
    Effect.forkScoped
  )

  return Effect.gen(function* () {
    const frames = yield* Queue.dropping<Buffer>(128)
    const bytes = yield* Ref.make(0)
    const peer = { frames, bytes }
    yield* Effect.acquireRelease(
      Ref.update(receivers, (peers) => [...peers, peer]),
      () => detach(peer)
    )
    const state = yield* station.status
    const updates = Stream.fromQueue(frames).pipe(
      Stream.tap((data) => Ref.update(bytes, (n) => n - data.length)),
      Stream.interruptWhen(station.shutdown)
    )
    return Response.stream(Stream.concat(Stream.make(pack({ type: 'status', state })), updates), {
      contentType: 'application/octet-stream',
      headers: { 'cache-control': 'no-store' }
    })
  }).pipe(Effect.catch((error) => Effect.succeed(reject(400, error.message))))
})

const routes = Effect.fn('StationServer.routes')(function* (
  station: typeof Station.Service,
  key: string
) {
  const router = yield* HttpRouter.make
  yield* router.add('GET', '/ready', Response.jsonUnsafe({ version: apiVersion }))
  yield* router.add('GET', '/stream', yield* messages(station))
  yield* router.add('POST', '/command', (request) =>
    Effect.gen(function* () {
      const id = request.headers['x-request-id'] ?? randomUUID()
      if (!/^[A-Za-z0-9_.-]{1,100}$/.test(id)) return reject(400, 'Invalid id')
      const input = yield* request.json.pipe(
        Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.kibibytes(256)),
        Effect.mapError(() => Error('Malformed or oversized command'))
      )
      const reply = yield* station.execute(input, id)
      return Response.jsonUnsafe(reply)
    }).pipe(Effect.catch((error) => Effect.succeed(reject(400, error.message))))
  )

  const handle = router
    .asHttpEffect()
    .pipe(Effect.catch(() => Effect.succeed(reject(404, 'Unknown route'))))
  return Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
    request.headers.authorization === 'Bearer ' + key
      ? handle
      : Effect.succeed(reject(401, 'Unauthorized'))
  )
})

// Acquire the pipe before opening the profile so racing clients cannot
// start two stations. The enclosing scope owns every connected peer.
export const listen = Effect.fn('StationServer.listen')(function* <E>(
  { socketPath, key }: Endpoint,
  station: Layer.Layer<Station, E>
) {
  const node = createServer({
    requestTimeout: 10000,
    headersTimeout: 5000,
    connectionsCheckingInterval: 1000
  })
  const server = yield* NodeHttpServer.make(() => node, {
    path: socketPath,
    exclusive: true,
    gracefulShutdownTimeout: 1000
  })
  yield* Effect.addFinalizer(() => Effect.sync(() => node.closeAllConnections()))
  const api = Context.get(yield* Layer.build(station), Station)
  yield* server.serve(yield* routes(api, key))
  return api.shutdown
})

export const serve = (profile: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const ep = yield* endpoint(profile)
      const shutdown = yield* listen(ep, stationLayer({ dir: ep.dir, exe: workerPath() }))
      yield* shutdown
    })
  ).pipe(Effect.provide(profilePlatform))
