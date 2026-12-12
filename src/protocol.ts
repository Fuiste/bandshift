import { createHash, randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import * as nodePath from 'node:path'
import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import * as NodePath from '@effect/platform-node/NodePath'
import * as Data from 'effect/Data'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'
import * as Path from 'effect/Path'
import * as Schedule from 'effect/Schedule'
import { decodeControl, type StationEvent } from './contract.ts'

export const apiVersion = 1
export const profileName = (name: string) => {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/.test(name))
    throw Error('Use a simple profile name of 1–40 letters, digits, _ or -')
  return name
}
export const profileDirectory = (
  profile: string,
  path: Pick<Path.Path, 'join' | 'resolve'> = nodePath
) =>
  path.resolve(
    process.env.BANDSHIFT_HOME ||
      path.join(process.env.LOCALAPPDATA || homedir(), 'Bandshift', 'stations'),
    profileName(profile)
  )

export const profilePlatform = Layer.merge(NodeFileSystem.layer, NodePath.layer)
class ProfileError extends Data.TaggedError('ProfileError')<{ message: string }> {}

export const endpoint = Effect.fn('Station.endpoint')(function* (profile: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const dir = yield* Effect.try({
    try: () => profileDirectory(profile, path),
    catch: (e) => new ProfileError({ message: e instanceof Error ? e.message : String(e) })
  })
  yield* fs.makeDirectory(dir, { recursive: true, mode: 0o700 })
  const file = path.join(dir, 'station.key')
  // Publish only complete keys. Linking the staged file is atomic, never
  // replaces a racing creator's key, and keeps the scope on one filesystem.
  const create = Effect.scoped(
    Effect.gen(function* () {
      const tmp = yield* fs.makeTempDirectoryScoped({ directory: dir, prefix: '.key-' })
      const staged = path.join(tmp, 'station.key')
      yield* fs.writeFileString(staged, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 })
      yield* fs.link(staged, file).pipe(
        Effect.catchIf(
          (e) => e.reason._tag === 'AlreadyExists',
          () => Effect.void
        )
      )
    })
  )
  const read = fs.readFileString(file)
  const key = yield* read.pipe(
    Effect.catchIf(
      (e) => e.reason._tag === 'NotFound',
      () => Effect.andThen(create, read)
    ),
    Effect.map((raw) => raw.trim()),
    Effect.filterOrFail(
      (key) => /^[\da-f]{64}$/.test(key),
      () => new ProfileError({ message: 'Station key unavailable' })
    ),
    // Older v1 clients create the final file before writing its contents.
    Effect.retry({ schedule: Schedule.spaced(20), times: 5, while: (e) => e instanceof ProfileError })
  )
  const id = createHash('sha256').update(key).digest('hex').slice(0, 32)
  const socketPath =
    process.platform === 'win32' ? '\\\\.\\pipe\\bandshift-' + id : path.join(dir, 'station.sock')
  return { dir, key, socketPath }
})
export type Endpoint = Effect.Success<ReturnType<typeof endpoint>>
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
