import { captureFolder, wavHeader } from './captures.ts'
export { captureFolder, wavHeader } from './captures.ts'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { attempt, failure, fault, type Fault } from './fault.ts'
import { EventsPage } from './contract.ts'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { statfs } from 'node:fs'
import { basename, join } from 'node:path'
import {
  audioRate,
  defaults,
  evolve,
  rate,
  Change,
  Persistent,
  type Config,
  type Entry,
  type Recording
} from './domain.ts'

const decodeStored = Schema.decodeUnknownEffect(Persistent)
const decodePage = Schema.decodeUnknownEffect(EventsPage)
const decodeChange = Schema.decodeUnknownEffect(Change)

const storage = <A>(run: () => A) => attempt('storage', run)

// Each transaction and its projection update are synchronous and indivisible.
// The handle is already registered for cleanup when recovery or migrations run.
export const openStore = Effect.fn('Store.open')(function* (dir: string) {
  const fs = yield* FileSystem.FileSystem
  yield* fs.makeDirectory(dir, { recursive: true, mode: 0o700 }).pipe(Effect.mapError(fault('storage')))
  const db = yield* Effect.acquireRelease(
    storage(() => {
      return new DatabaseSync(join(dir, 'session.sqlite'))
    }),
    (db) => storage(() => db.close()).pipe(Effect.catch((error) => Effect.logError(error)))
  )
  const recovered = yield* storage(() => {
    db.exec(
      'PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;' +
        'CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY, at TEXT DEFAULT CURRENT_TIMESTAMP, kind TEXT, patch TEXT);' +
        'CREATE TABLE IF NOT EXISTS snapshot (id INTEGER PRIMARY KEY CHECK (id=1), data TEXT);' +
        'CREATE TABLE IF NOT EXISTS receipts (key TEXT PRIMARY KEY, body TEXT, revision INTEGER);'
    )
    const row = db.prepare('SELECT data FROM snapshot WHERE id=1').get()
    const data = row ? JSON.parse(String(row.data)) : {}
    return {
      stored: { ...defaults, ...data, inputs: { ...defaults.inputs, ...data.inputs } },
      cursor: Number(db.prepare('SELECT MAX(seq) AS cursor FROM events').get()?.cursor ?? 0)
    }
  })
  let stored = yield* decodeStored(recovered.stored).pipe(Effect.mapError(fault('storage')))
  let cursor = recovered.cursor
  const commit = Effect.fn('Store.commit')(function* (
    kind: string,
    patch: Change,
    key?: string,
    body?: string
  ) {
    const checked = yield* decodeChange(patch).pipe(Effect.mapError(fault('storage')))
    yield* storage(() => {
      const after = evolve(stored, checked)
      db.exec('BEGIN IMMEDIATE')
      try {
        const record = db
          .prepare('INSERT INTO events(kind,patch) VALUES(?,?)')
          .run(kind, JSON.stringify(checked))
        const id = Number(record.lastInsertRowid)
        db.prepare('INSERT OR REPLACE INTO snapshot(id,data) VALUES(1,?)').run(JSON.stringify(after))
        if (key)
          db.prepare('INSERT INTO receipts(key,body,revision) VALUES(?,?,?)').run(key, body ?? '', id)
        if (id % 100 === 0) {
          db.prepare('DELETE FROM events WHERE seq<=?').run(id - 2000)
          db.prepare('DELETE FROM receipts WHERE revision<=?').run(id - 2000)
        }
        db.exec('COMMIT')
        cursor = id
        stored = after
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    })
  })
  const receipt = (key: string) =>
    storage(() => {
      const row = db.prepare('SELECT body,revision FROM receipts WHERE key=?').get(key)
      return row && { body: String(row.body), revision: Number(row.revision) }
    })
  const events = Effect.fn('Store.events')(function* (after: number) {
    const page = yield* storage(() => {
      const rows = db.prepare('SELECT * FROM events WHERE seq>? ORDER BY seq LIMIT 20').all(after)
      const next = Number(rows.at(-1)?.seq ?? cursor)
      return {
        revision: cursor,
        next,
        hasMore: next < cursor,
        gap: after > cursor || (rows.length > 0 && Number(rows[0]!.seq) !== after + 1),
        events: rows.map((row) => ({ ...row, patch: JSON.parse(String(row.patch)) }))
      }
    })
    return yield* decodePage(page).pipe(Effect.mapError(fault('storage')))
  })
  return {
    commit,
    receipt,
    events,
    get value() {
      return stored
    },
    get revision() {
      return cursor
    }
  }
})
export class Store extends Context.Service<Store, Effect.Success<ReturnType<typeof openStore>>>()(
  'bandshift/Store'
) {}
export const storeLayer = (dir: string) => Layer.effect(Store, openStore(dir))

export const utc = (t: number) => new Date(t).toISOString().slice(11, 19)

const freeBytes = (dir: string) =>
  Effect.callback<number, Fault>((resume) => {
    statfs(dir, (error, result) =>
      resume(
        error ? Effect.fail(fault('capture')(error)) : Effect.succeed(result.bavail * result.bsize)
      )
    )
  })

export const openCapture = Effect.fn('Capture.open')(
  function* (dir: string, c: Config, kind: Recording['kind'], started: number, center = c.hz) {
    const fs = yield* FileSystem.FileSystem
    const iq = kind === 'iq',
      id = randomUUID(),
      folder = captureFolder(dir)
    yield* fs.makeDirectory(folder, { recursive: true, mode: 0o700 })
    const path = join(
      folder,
      new Date(started).toISOString().replace(/[:.]/g, '-') + '-' + c.hz + '-' + id.slice(0, 8)
    )
    const file = path + (iq ? '.sigmf-data' : '.wav')
    const free = yield* freeBytes(folder)
    const limit = Math.min(free - 256 * 1024 ** 2, iq ? 8 * 1024 ** 3 : 2 * 1024 ** 3)
    if (limit < 16 * 1024 ** 2)
      return yield* failure('capture', 'Low disk space. At least 272 MiB free required.')
    const handle = yield* fs.open(file, { flag: 'wx', mode: 0o600 })
    if (!iq) yield* handle.writeAll(wavHeader(0))
    else
      yield* fs.writeFileString(
        path + '.sigmf-meta',
        JSON.stringify(
          {
            global: {
              'core:datatype': 'cu8',
              'core:sample_rate': rate,
              'core:version': '1.2.5',
              'core:recorder': 'Bandshift',
              'core:description': c.mode + ' / ' + c.hz + ' Hz'
            },
            captures: [
              {
                'core:sample_start': 0,
                'core:frequency': center,
                'core:datetime': new Date(started).toISOString()
              }
            ],
            annotations: []
          },
          null,
          2
        ),
        { flag: 'wx' }
      )

    let size = 0,
      finished = false
    const flushHeader = Effect.gen(function* () {
      yield* handle.seek(0n, 'start')
      yield* handle.writeAll(wavHeader(size))
      yield* handle.seek(BigInt(44 + size), 'start')
    })
    const write = (data: Buffer) =>
      Effect.gen(function* () {
        if (finished) return yield* failure('capture', 'Already closed')
        if (size + data.length > limit)
          return yield* failure('capture', 'Capture limit reached. Valid prefix saved.')
        // Preserve the last complete sample block if a partial write fails.
        yield* handle.writeAll(data).pipe(Effect.tapError(() => handle.truncate((iq ? 0 : 44) + size)))
        size += data.length
        if (!iq && size % (audioRate * 2 * 5) < data.length) yield* flushHeader
      }).pipe(Effect.mapError(fault('capture')), Effect.uninterruptible)

    const finish = Effect.gen(function* () {
      if (finished) return yield* failure('capture', 'Already closed')
      if (!iq) yield* flushHeader
      yield* handle.sync
      finished = true
      const seconds = size / 2 / (iq ? rate : audioRate)
      return {
        id,
        hz: c.hz,
        mode: c.mode,
        name: c.hz / 1e6 + ' MHz · ' + c.mode,
        kind: iq ? 'I/Q' : 'Audio',
        time: utc(started),
        detail: seconds.toFixed(1) + ' s · ' + (iq ? '2.4 MS/s' : '48 kHz'),
        file
      } satisfies Entry
    }).pipe(Effect.mapError(fault('capture')), Effect.uninterruptible)
    // Register after the handle so the header is valid before the scope closes the file.
    yield* Effect.addFinalizer(() =>
      finished ? Effect.void : finish.pipe(Effect.catch((error) => Effect.logError(error)))
    )
    return { info: { kind, started }, write, finish }
  },
  Effect.mapError(fault('capture'))
)
export type Capture = Effect.Success<ReturnType<typeof openCapture>>

const readSigmf = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      global: Schema.Struct({
        'core:sample_rate': Schema.Literal(rate),
        'core:datatype': Schema.Literal('cu8')
      }),
      captures: Schema.Array(Schema.Struct({ 'core:frequency': Schema.optional(Schema.Int) }))
    })
  )
)
export const sigmfCenter = Effect.fn('Capture.metadata')(function* (file: string) {
  if (!file.toLowerCase().endsWith('.sigmf-data')) return undefined
  const fs = yield* FileSystem.FileSystem
  const metadata = yield* fs
    .readFileString(file.slice(0, -4) + 'meta')
    .pipe(Effect.mapError(fault('storage')))
  const data = yield* readSigmf(metadata).pipe(
    Effect.mapError(() => failure('storage', 'Expected SigMF cu8 at 2.4 MS/s'))
  )
  const center = data.captures[0]?.['core:frequency']
  if (!center || center <= 0 || center > 4200000000)
    return yield* failure('storage', 'Missing SigMF center for ' + basename(file))
  return center
})
export function history(capacity = audioRate * 60) {
  const ring = Buffer.alloc(capacity)
  let head = 0,
    total = 0
  return {
    clear() {
      head = 0
      total = 0
    },
    write(data: Buffer) {
      if (data.length > capacity) data = data.subarray(-capacity)
      const a = data.copy(ring, head)
      if (a < data.length) data.copy(ring, 0, a)
      total = Math.min(capacity, total + data.length)
      head = (head + data.length) % capacity
    },
    snapshot() {
      return total < capacity
        ? ring.subarray(0, total)
        : Buffer.concat([ring.subarray(head), ring.subarray(0, head)])
    }
  }
}
