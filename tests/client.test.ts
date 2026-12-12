import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, type RequestListener } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as Effect from 'effect/Effect'
import * as Stream from 'effect/Stream'
import { ClientError, clientLayer, StationClient } from '../src/client.ts'
import { defaultConfig } from '../src/domain.ts'
import { profilePlatform, endpoint, pack } from '../src/protocol.ts'

async function fixture(t: TestContext, handler: RequestListener) {
  const dir = mkdtempSync(join(tmpdir(), 'bandshift-client-'))
  const previous = process.env.BANDSHIFT_HOME
  process.env.BANDSHIFT_HOME = dir
  const { socketPath, key } = await Effect.runPromise(
    endpoint('fixture').pipe(Effect.provide(profilePlatform))
  )
  const server = createServer((req, res) => {
    assert.equal(req.headers.authorization, 'Bearer ' + key)
    handler(req, res)
  })
  t.after(async () => {
    if (server.listening) {
      server.close()
      server.closeAllConnections()
      await once(server, 'close')
    }
    if (previous === undefined) delete process.env.BANDSHIFT_HOME
    else process.env.BANDSHIFT_HOME = previous
    rmSync(dir, { recursive: true, force: true })
  })
  return Effect.promise(async () => {
    server.listen({ path: socketPath, exclusive: true })
    await once(server, 'listening')
  })
}

test('client starts a missing station once, sends v1 requests and checks replies', async (t) => {
  const ids: unknown[] = []
  const plan = { id: 'station-plan', config: defaultConfig, impacts: [], revision: 3 }
  const start = await fixture(t, (req, res) => {
    if (req.url === '/ready') return res.end('{"version":1}')
    assert.equal(req.url, '/command')
    assert.equal(req.method, 'POST')
    ids.push(req.headers['x-request-id'])
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      body += chunk
    })
    req.on('end', () => {
      if (JSON.parse(body).op === 'apply') {
        res.writeHead(400)
        return res.end('{"error":"Plan expired"}')
      }
      res.end(JSON.stringify(plan))
    })
  })
  await Effect.runPromise(
    Effect.gen(function* () {
      const client = yield* StationClient
      const plans = yield* Effect.all(
        ['one', 'two'].map((id) => client.request({ op: 'plan', config: {} }, id)),
        { concurrency: 2 }
      )
      assert.deepEqual(plans, [plan, plan])
      const expired = yield* Effect.flip(client.request({ op: 'apply', id: plan.id }))
      assert.equal(expired.message, 'Plan expired')
      assert.ok((yield* Effect.flip(client.request({ op: 'status' }))) instanceof ClientError)
    }).pipe(Effect.provide(clientLayer('fixture', start)))
  )
  assert.deepEqual(ids.slice(0, 2).sort(), ['one', 'two'])
  assert.equal(ids[2], 'apply-station-plan')
})

test(
  'client releases the active stream as soon as its consumer stops',
  { timeout: 4000 },
  async (t) => {
    const closed = Promise.withResolvers<void>()
    const event = { type: 'audio' as const, pcm: Buffer.from([1, 2, 3, 4]) }
    const start = await fixture(t, (req, res) => {
      if (req.url === '/ready') return res.end('{"version":1}')
      assert.equal(req.url, '/stream')
      res.once('close', closed.resolve)
      res.write(pack(event))
    })
    await Effect.runPromise(
      Effect.gen(function* () {
        const client = yield* StationClient
        const events = yield* client.events.pipe(Stream.take(1), Stream.runCollect)
        assert.deepEqual(events, [event])
        yield* Effect.promise(() => closed.promise)
      }).pipe(Effect.provide(clientLayer('fixture', start)))
    )
  }
)

test('reconnecting after a completed stream uses a fresh pipe', async (t) => {
  const retired = new WeakSet<object>()
  const start = await fixture(t, (req, res) => {
    if (retired.has(req.socket)) {
      res.writeHead(400)
      return res.end('{"error":"Station closing"}')
    }
    if (req.url === '/ready') return res.end('{"version":1}')
    if (req.url === '/stream') {
      retired.add(req.socket)
      return res.end(pack({ type: 'error', message: 'stopping' }))
    }
    res.end(JSON.stringify({ id: 'fresh', config: defaultConfig, impacts: [], revision: 1 }))
  })
  await Effect.runPromise(
    Effect.gen(function* () {
      const client = yield* StationClient
      const lost = yield* Effect.flip(Stream.runDrain(client.events))
      assert.equal(lost.message, 'Station disconnected')
      const plan = yield* client.request({ op: 'plan', config: {} })
      assert.equal(plan.id, 'fresh')
    }).pipe(Effect.provide(clientLayer('fixture', start)))
  )
})

test('shutdown never launches a missing station and version mismatch prevents writes', async (t) => {
  const start = await fixture(t, (req, res) => {
    assert.equal(req.url, '/ready')
    res.end('{"version":2}')
  })
  const noStart = Effect.die('unexpected launch')
  await Effect.runPromise(
    Effect.gen(function* () {
      const client = yield* StationClient
      assert.ok((yield* Effect.flip(client.request({ op: 'shutdown' }))) instanceof ClientError)
      yield* start
      const mismatch = yield* Effect.flip(client.request({ op: 'stop' }))
      assert.match(mismatch.message, /Incompatible/)
    }).pipe(Effect.provide(clientLayer('fixture', noStart)))
  )
})
