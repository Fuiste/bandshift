import * as Context from 'effect/Context'
import * as Data from 'effect/Data'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Option from 'effect/Option'
import * as Path from 'effect/Path'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { DesktopCommand } from './bridge.ts'
import { captureFolder, wavHeader } from './captures.ts'
import { StationClient } from './client.ts'
import { audioRate } from './domain.ts'
import { readBookmarks } from './import.ts'

export class DesktopError extends Data.TaggedError('DesktopError')<{ message: string }> {}
export class Desktop extends Context.Service<
  Desktop,
  {
    readonly directory: string
    readonly choose: (purpose: 'import' | 'browse') => Effect.Effect<string, DesktopError>
    readonly reveal: (file: string) => Effect.Effect<void, DesktopError>
  }
>()('bandshift/Desktop') {}

const unavailable = new DesktopError({ message: 'Recording unavailable' })

// Never accept a path from the renderer, even for a reveal. Check both the
// journal spelling and the target of any junctions inside the capture folder.
const recording = Effect.fn('Desktop.recording')(function* (directory: string, id: string) {
  const client = yield* StationClient
  const state = yield* client.request({ op: 'status' })
  const file = state.journal.find((entry) => entry.id === id)?.file
  if (!file) return yield* unavailable
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = captureFolder(directory)
  const inside = (base: string, candidate: string) =>
    Option.isSome(path.resolveWithin(base, path.relative(base, candidate)))
  if (!inside(root, file)) return yield* unavailable
  const base = yield* fs.realPath(root)
  const target = yield* fs.realPath(file)
  if (!inside(base, target) || (yield* fs.stat(target)).type !== 'File') return yield* unavailable
  return target
})

const preview = Effect.fn('Desktop.preview')(function* (file: string) {
  if (!file.endsWith('.wav'))
    return yield* new DesktopError({ message: 'Only WAV audio can be previewed' })
  const fs = yield* FileSystem.FileSystem
  const chunks = yield* fs
    .stream(file, { bytesToRead: 44 + 60 * audioRate * 2 })
    .pipe(Stream.runCollect)
  const data = Buffer.concat(chunks)
  if (
    data.length <= 44 ||
    data.toString('ascii', 0, 4) !== 'RIFF' ||
    data.toString('ascii', 8, 12) !== 'WAVE' ||
    data.toString('ascii', 36, 40) !== 'data'
  )
    return yield* new DesktopError({ message: 'Invalid WAV recording' })
  wavHeader(data.length - 44).copy(data)
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
})

const decode = Schema.decodeUnknownEffect(DesktopCommand, { onExcessProperty: 'error' })
export const execute = Effect.fn('Desktop.execute')(function* (input: unknown) {
  const command = yield* decode(input)
  const host = yield* Desktop
  switch (command.op) {
    case 'import': {
      const file = yield* host.choose('import')
      return file ? yield* readBookmarks(file, []) : null
    }
    case 'browse':
      return yield* host.choose('browse')
    case 'preview':
      return yield* preview(yield* recording(host.directory, command.id))
    case 'reveal':
      return yield* host.reveal(yield* recording(host.directory, command.id))
    default:
      return yield* (yield* StationClient).request(command)
  }
})
