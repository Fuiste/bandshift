import { request as http, type IncomingMessage } from 'node:http'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { Command } from './domain.ts'
import { apiVersion, endpoint, unpack } from './protocol.ts'
import type { StationEvent } from './station.ts'
export type { StationEvent } from './station.ts'
const connect = (profile: string, path: string, body?: string, id?: string) =>
  new Promise<IncomingMessage>((resolve, reject) => {
    const { socketPath, key } = endpoint(profile)
    const req = http(
      {
        socketPath,
        path,
        agent: false,
        method: body ? 'POST' : 'GET',
        headers: { authorization: 'Bearer ' + key, ...(id ? { 'x-request-id': id } : {}) }
      },
      (res) => {
        req.setTimeout(0)
        resolve(res)
      }
    )
    req.setTimeout(path === '/ready' ? 900 : 30000, () =>
      req.destroy(Error('Station request timed out'))
    )
    req.once('error', reject)
    req.end(body)
  })
async function decode(res: IncomingMessage) {
  let data = ''
  res.setEncoding('utf8')
  for await (const chunk of res) data += chunk
  const value = JSON.parse(data)
  if (res.statusCode !== 200) throw Error(value.error || 'Station unavailable')
  return value
}
const starting = new Map<string, Promise<void>>()
async function ready(profile: string) {
  try {
    const hello = await decode(await connect(profile, '/ready'))
    if (hello.version !== apiVersion)
      throw Error('Incompatible station. Stop the previous version first.')
    return true
  } catch (e) {
    if (
      ['ENOENT', 'ECONNREFUSED', 'EPIPE', 'ECONNRESET'].includes(
        (e as NodeJS.ErrnoException).code ?? ''
      )
    )
      return false
    throw e
  }
}
async function launch(profile: string) {
  if (await ready(profile)) return
  const cp = spawn(process.execPath, [join(__dirname, 'cli.cjs'), 'serve', '--profile', profile], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    detached: true,
    windowsHide: true,
    stdio: 'ignore'
  })
  let failure: Error | undefined
  cp.once('error', (e) => {
    failure = e
  })
  cp.unref()
  for (let n = 0; n < 100; n++) {
    if (failure) throw failure
    await delay(80)
    if (await ready(profile)) return
  }
  throw Error('Station start failed. Run bandshift serve in a terminal to inspect startup.')
}
function ensure(profile: string) {
  const pending = starting.get(profile)
  if (pending) return pending
  const start = launch(profile).finally(() => starting.delete(profile))
  starting.set(profile, start)
  return start
}
export async function request(
  profile: string,
  command: Command,
  id: string = command.op === 'apply' ? 'apply-' + command.id : randomUUID()
): Promise<unknown> {
  if (command.op !== 'shutdown') await ensure(profile)
  return decode(await connect(profile, '/command', JSON.stringify(command), id))
}
export async function subscribe(
  profile: string,
  callback: (event: StationEvent) => void
): Promise<() => void> {
  await ensure(profile)
  const res = await connect(profile, '/stream')
  if (res.statusCode !== 200) await decode(res)
  let closed = false
  const push = unpack(callback)
  res.on('data', (chunk) => {
    try {
      push(chunk)
    } catch (e) {
      res.destroy(e as Error)
    }
  })
  res.on('error', () => {})
  res.once('close', () => {
    if (!closed) callback({ type: 'error', message: 'Station disconnected' })
  })
  return () => {
    closed = true
    res.destroy()
  }
}
