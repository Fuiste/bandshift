import { createServer, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { apiVersion, endpoint, pack } from './protocol.ts'
import { runtime, type StationEvent } from './station.ts'
import { reason } from './radio.ts'
export const workerPath = () =>
  join(
    process.versions.electron && __dirname.includes('app.asar') ? join(__dirname, '../..') : __dirname,
    'bin',
    'bandshift-dsp.exe'
  )
export async function serve(profile: string) {
  const ep = endpoint(profile)
  const streams = new Set<ServerResponse>()
  const end = Promise.withResolvers<void>()
  let drop = () => {},
    closing = false
  function send(e: StationEvent) {
    if (!streams.size) return
    const data = pack(e)
    for (const client of streams) {
      if (client.destroyed) continue
      if (client.writableLength > 512 * 1024) {
        if (e.type === 'status' || e.type === 'error') client.destroy()
        drop()
        continue
      }
      client.write(data)
    }
  }
  const station = runtime({ dir: ep.dir, exe: workerPath(), send, shutdown: end.resolve })
  const server = createServer(async (req, res) => {
    const json = (code: number, body: unknown) => {
      if (!res.destroyed && !res.headersSent) {
        res.writeHead(code, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(body))
      }
    }
    res.on('error', () => res.destroy())
    if (req.headers.authorization !== 'Bearer ' + ep.key) return json(401, { error: 'Unauthorized' })
    if (closing) return json(503, { error: 'Station closing' })
    try {
      if (req.method === 'GET' && req.url === '/ready') return json(200, { version: apiVersion })
      if (req.method === 'GET' && req.url === '/stream') {
        const state = await station.request({ op: 'status' })
        if (res.destroyed) return
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' })
        res.write(pack({ type: 'status', state: state as import('./station.ts').Snapshot }))
        streams.add(res)
        res.on('close', () => streams.delete(res))
        return
      }
      if (req.method !== 'POST' || req.url !== '/command') return json(404, { error: 'Unknown route' })
      const id = req.headers['x-request-id'] ?? randomUUID()
      if (typeof id !== 'string' || !/^[A-Za-z0-9_.-]{1,100}$/.test(id)) throw Error('Invalid id')
      let body = ''
      req.setEncoding('utf8')
      for await (const chunk of req) {
        body += chunk
        if (body.length > 262144) throw Error('Command too large')
      }
      json(200, await station.request(JSON.parse(body), id))
    } catch (e) {
      json(400, { error: reason(e).slice(0, 1000) })
    }
  })
  server.requestTimeout = 10000
  server.headersTimeout = 5000
  const shutdown = () => end.resolve()
  let timer: NodeJS.Timeout | undefined
  try {
    server.listen({ path: ep.socketPath, exclusive: true })
    await once(server, 'listening')
    process.once('SIGTERM', shutdown)
    process.once('SIGINT', shutdown)
    const api = await station.service()
    drop = api.drop
    timer = setInterval(() => {
      if (streams.size) api.broadcast()
    }, 1000)
    await end.promise
  } finally {
    closing = true
    clearInterval(timer)
    process.off('SIGTERM', shutdown)
    process.off('SIGINT', shutdown)
    for (const stream of streams) stream.end()
    if (server.listening) {
      const stopped = once(server, 'close')
      server.close()
      const force = setTimeout(() => server.closeAllConnections(), 1000)
      await stopped
      clearTimeout(force)
    }
    await station.dispose()
  }
}
