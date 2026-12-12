import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { StationEvent } from './station.ts'
export const apiVersion = 1
export const profileName = (name: string) => {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/.test(name))
    throw Error('Use a simple profile name of 1–40 letters, digits, _ or -')
  return name
}
export function endpoint(profile: string) {
  const dir = resolve(
    process.env.BANDSHIFT_HOME || join(process.env.LOCALAPPDATA || homedir(), 'Bandshift', 'stations'),
    profileName(profile)
  )
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = join(dir, 'station.key')
  try {
    writeFileSync(file, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
  }
  const key = readFileSync(file, 'utf8').trim()
  if (!/^[\da-f]{64}$/.test(key)) throw Error('Station key unavailable')
  const id = createHash('sha256').update(key).digest('hex').slice(0, 32)
  const socketPath =
    process.platform === 'win32' ? '\\\\.\\pipe\\bandshift-' + id : join(dir, 'station.sock')
  return { dir, key, socketPath }
}
export function pack(e: StationEvent) {
  const b = e.type === 'audio' ? e.pcm : e.type === 'spectrum' ? e.bins : Buffer.from(JSON.stringify(e))
  const n = e.type === 'spectrum' ? 9 : 5
  const out = Buffer.allocUnsafe(b.length + n)
  out.writeUInt32BE(b.length + n - 4)
  out[4] = e.type === 'audio' ? 1 : e.type === 'spectrum' ? 2 : 0
  if (e.type === 'spectrum') out.writeFloatLE(e.peak, 5)
  b.copy(out, n)
  return out
}
export function unpack(receive: (e: StationEvent) => void) {
  let buffer: Buffer = Buffer.alloc(0)
  return (data: Buffer) => {
    buffer = buffer.length ? Buffer.concat([buffer, data]) : data
    while (buffer.length >= 4) {
      const size = buffer.readUInt32BE(0)
      if (size > 8 * 1024 * 1024 || !size) throw Error('Invalid station frame length')
      if (buffer.length < size + 4) return
      const frame = buffer.subarray(4, size + 4)
      buffer = buffer.subarray(size + 4)
      if (frame[0] === 1) receive({ type: 'audio', pcm: frame.subarray(1) })
      else if (frame[0] === 2)
        receive({ type: 'spectrum', peak: frame.readFloatLE(1), bins: frame.subarray(5) })
      else receive(JSON.parse(frame.toString('utf8', 1)))
    }
  }
}
