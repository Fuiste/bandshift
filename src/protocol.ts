import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { decodeControl, type StationEvent } from './contract.ts'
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
function decodeFrame(frame: Buffer): StationEvent {
  switch (frame[0]) {
    case 0:
      return decodeControl(JSON.parse(frame.toString('utf8', 1)))
    case 1:
      if (frame.length < 3 || (frame.length - 1) % 2) throw Error('Invalid PCM frame')
      return { type: 'audio', pcm: frame.subarray(1) }
    case 2:
      if (frame.length !== 2048 + 5 || !Number.isFinite(frame.readFloatLE(1)))
        throw Error('Invalid spectrum frame')
      return { type: 'spectrum', peak: frame.readFloatLE(1), bins: frame.subarray(5) }
    default:
      throw Error('Unknown station frame')
  }
}

// One decoder per connection. Fill each split frame once even when the pipe
// fragments large status snapshots into many small reads.
export function unpack() {
  const header = Buffer.allocUnsafe(4)
  let target: Buffer = header
  let filled = 0
  return (chunk: Uint8Array): StationEvent[] => {
    const events: StationEvent[] = []
    const data = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
    let offset = 0
    while (offset < data.length) {
      const count = data.copy(target, filled, offset, offset + target.length - filled)
      filled += count
      offset += count
      if (filled !== target.length) continue
      filled = 0
      if (target === header) {
        const size = header.readUInt32BE(0)
        if (!size || size > 8 * 1024 * 1024) throw Error('Invalid station frame length')
        target = Buffer.allocUnsafe(size)
      } else {
        events.push(decodeFrame(target))
        target = header
      }
    }
    return events
  }
}
