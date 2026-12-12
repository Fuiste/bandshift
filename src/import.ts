import * as Data from 'effect/Data'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Result from 'effect/Result'
import * as S from 'effect/Schema'
import type { Memory, Mode } from './domain.ts'

// Numeric modes in SDR++ frequency_manager. DSB and RAW have no lossless
// counterpart in listening memories, so surface them in the preview.
// https://github.com/AlexandreRouma/SDRPlusPlus/blob/master/misc_modules/frequency_manager/src/main.cpp
const modes: readonly (Mode | undefined)[] = ['NFM', 'WFM', 'AM', undefined, 'USB', 'CW', 'LSB']
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export class BookmarkError extends Data.TaggedError('BookmarkError')<{ message: string }> {}
export type BookmarkPreview = {
  readonly add: readonly Memory[]
  readonly skipped: readonly { readonly name: string; readonly reason: string }[]
}
const invalid = (message: string) => Result.fail(new BookmarkError({ message }))
export function previewBookmarks(
  data: unknown,
  bank: readonly Memory[]
): Result.Result<BookmarkPreview, BookmarkError> {
  if (!object(data)) return invalid('Expected an SDR++ frequency manager file')
  const groups = object(data.lists) ? Object.values(data.lists) : object(data.bookmarks) ? [data] : null
  if (!groups) return invalid('Missing SDR++ lists or bookmarks')
  const add: Memory[] = []
  const skipped: { name: string; reason: string }[] = []
  const names = new Set(bank.map((x) => x.name.toLowerCase()))
  const pairs = new Set(bank.map((x) => x.hz + '/' + x.mode))
  for (const group of groups) {
    if (!object(group)) return invalid('Invalid SDR++ list')
    const entries = group.bookmarks ?? group
    if (!object(entries)) return invalid('Invalid SDR++ bookmarks')
    for (const [raw, value] of Object.entries(entries)) {
      const name = raw.trim()
      const reject = (reason: string) => skipped.push({ name, reason })
      if (!name || name.length > 128 || /[\u0000-\u001f]/u.test(name) || !object(value)) {
        reject('invalid bookmark')
        continue
      }
      const hz = value.frequency
      const mode = typeof value.mode === 'number' ? modes[value.mode] : undefined
      if (!mode) reject('unsupported mode')
      else if (typeof hz !== 'number' || !Number.isInteger(hz) || hz < 1 || hz > 4_200_000_000)
        reject('invalid frequency')
      else if (names.has(name.toLowerCase())) reject('duplicate name')
      else if (pairs.has(hz + '/' + mode)) reject('duplicate frequency and mode')
      else if (bank.length + add.length >= 512) reject('memory bank full')
      else {
        add.push({ name, hz, mode })
        names.add(name.toLowerCase())
        pairs.add(hz + '/' + mode)
      }
    }
  }
  return Result.succeed({ add, skipped })
}

const decodeDocument = S.decodeUnknownEffect(S.fromJsonString(S.JsonObject))
export const readBookmarks = Effect.fn('Bookmarks.read')(function* (
  path: string,
  bank: readonly Memory[]
) {
  const fs = yield* FileSystem.FileSystem
  const info = yield* fs.stat(path)
  if (info.type !== 'File' || info.size > 4n * 1024n * 1024n)
    return yield* new BookmarkError({ message: 'Expected a bookmark JSON file no larger than 4 MiB' })
  const text = yield* fs.readFileString(path)
  const document = yield* decodeDocument(text.replace(/^\uFEFF/, ''))
  return yield* Effect.fromResult(previewBookmarks(document, bank))
})
