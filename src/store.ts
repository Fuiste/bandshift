import { Context, Effect, Layer, Schema } from 'effect'
import { attempt } from './fault.ts'
import { EventsPage } from './contract.ts'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  statfsSync,
  writeFileSync,
  writeSync
} from 'node:fs'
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

const decodeStored = Schema.decodeUnknownSync(Persistent)
const decodePage = Schema.decodeUnknownSync(EventsPage)
const decodeChange = Schema.decodeUnknownSync(Change)

const storage = <A>(run: () => A) => attempt('storage', run)

// Each transaction and its projection update are synchronous and indivisible.
// The handle is already registered for cleanup when recovery or migrations run.
export const openStore = Effect.fn('Store.open')(function* (dir: string) {
  const db = yield* Effect.acquireRelease(
    storage(() => {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      return new DatabaseSync(join(dir, 'session.sqlite'))
    }),
    (db) => storage(() => db.close()).pipe(Effect.orDie)
  )
  let { stored, cursor } = yield* storage(() => {
    db.exec(
      'PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;' +
        'CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY, at TEXT DEFAULT CURRENT_TIMESTAMP, kind TEXT, patch TEXT);' +
        'CREATE TABLE IF NOT EXISTS snapshot (id INTEGER PRIMARY KEY CHECK (id=1), data TEXT);' +
        'CREATE TABLE IF NOT EXISTS receipts (key TEXT PRIMARY KEY, body TEXT, revision INTEGER);'
    )
    const row = db.prepare('SELECT data FROM snapshot WHERE id=1').get()
    const data = row ? JSON.parse(String(row.data)) : {}
    return {
      stored: decodeStored({ ...defaults, ...data, inputs: { ...defaults.inputs, ...data.inputs } }),
      cursor: Number(db.prepare('SELECT MAX(seq) AS cursor FROM events').get()?.cursor ?? 0)
    }
  })
  const commit = (kind: string, patch: Change, key?: string, body?: string) =>
    storage(() => {
      const checked = decodeChange(patch)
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
  const receipt = (key: string) =>
    storage(() => {
      const row = db.prepare('SELECT body,revision FROM receipts WHERE key=?').get(key)
      return row && { body: String(row.body), revision: Number(row.revision) }
    })
  const events = (after: number) =>
    storage(() => {
      const rows = db.prepare('SELECT * FROM events WHERE seq>? ORDER BY seq LIMIT 20').all(after)
      const next = Number(rows.at(-1)?.seq ?? cursor)
      return decodePage({
        revision: cursor,
        next,
        hasMore: next < cursor,
        gap: after > cursor || (rows.length > 0 && Number(rows[0]!.seq) !== after + 1),
        events: rows.map((row) => ({ ...row, patch: JSON.parse(String(row.patch)) }))
      })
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

export function wavHeader(length: number) {
  const b = Buffer.alloc(44)
  b.write('RIFF')
  b.writeUInt32LE(length + 36, 4)
  b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(1, 22)
  b.writeUInt32LE(audioRate, 24)
  b.writeUInt32LE(audioRate * 2, 28)
  b.writeUInt16LE(2, 32)
  b.writeUInt16LE(16, 34)
  b.write('data', 36)
  b.writeUInt32LE(length, 40)
  return b
}
export const captureFolder = (dir: string) => join(dir, 'captures')
export const utc = (t: number) => new Date(t).toISOString().slice(11, 19)
function createWriter(dir: string, c: Config, kind: Recording['kind'], started: number, center = c.hz) {
  const iq = kind === 'iq',
    id = randomUUID(),
    folder = captureFolder(dir)
  mkdirSync(folder, { recursive: true })
  const path = join(
    folder,
    new Date(started).toISOString().replace(/[:.]/g, '-') + '-' + c.hz + '-' + id.slice(0, 8)
  )
  const file = path + (iq ? '.sigmf-data' : '.wav')
  const free = statfsSync(folder)
  const limit = Math.min(free.bavail * free.bsize - 256 * 1024 ** 2, iq ? 8 * 1024 ** 3 : 2 * 1024 ** 3)
  if (limit < 16 * 1024 ** 2) throw Error('Low disk space. At least 272 MiB free required.')
  const fd = openSync(file, 'wx', 0o600)
  try {
    if (!iq) writeSync(fd, wavHeader(0))
    else
      writeFileSync(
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
  } catch (e) {
    closeSync(fd)
    throw e
  }
  let size = 0,
    closed = false
  function write(data: Buffer) {
    if (size + data.length > limit) throw Error('Capture limit reached. Valid prefix saved.')
    let offset = 0
    while (offset < data.length) {
      const written = writeSync(fd, data, offset)
      if (written === 0) throw Error('Capture write stalled')
      offset += written
      size += written
    }
    if (!iq && size % (audioRate * 2 * 5) < data.length) writeSync(fd, wavHeader(size), 0, 44, 0)
  }
  function finish(): Entry {
    if (closed) throw Error('Already closed')
    closed = true
    try {
      if (!iq) writeSync(fd, wavHeader(size), 0, 44, 0)
    } finally {
      closeSync(fd)
    }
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
    }
  }
  return {
    info: { kind, started },
    write,
    finish,
    close: () => {
      if (!closed) finish()
    }
  }
}

export const openCapture = Effect.fn('Capture.open')(function* (
  dir: string,
  c: Config,
  kind: Recording['kind'],
  started: number,
  center = c.hz
) {
  const writer = yield* Effect.acquireRelease(
    attempt('capture', () => createWriter(dir, c, kind, started, center)),
    (w) => attempt('capture', w.close).pipe(Effect.catch((error) => Effect.logError(error)))
  )
  return {
    info: writer.info,
    write: (data: Buffer) => attempt('capture', () => writer.write(data)),
    finish: attempt('capture', writer.finish)
  }
})
export type Capture = Effect.Success<ReturnType<typeof openCapture>>

export const sigmfCenter = (file: string) =>
  attempt('storage', () => {
    if (!file.toLowerCase().endsWith('.sigmf-data')) return undefined
    const data = JSON.parse(readFileSync(file.slice(0, -4) + 'meta', 'utf8'))
    if (data.global?.['core:sample_rate'] !== rate || data.global?.['core:datatype'] !== 'cu8')
      throw Error('Expected SigMF cu8 at 2.4 MS/s')
    const center = data.captures?.[0]?.['core:frequency']
    if (!Number.isSafeInteger(center) || center <= 0)
      throw Error('Missing SigMF center for ' + basename(file))
    return center as number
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
