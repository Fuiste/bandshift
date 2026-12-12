import { createConnection } from 'node:net'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as Stream from 'effect/Stream'
import * as NodeStream from '@effect/platform-node/NodeStream'
import { attempt, failure, fault, type Fault } from './fault.ts'
import type { Flight } from './domain.ts'
import { tcpAddress } from './radio.ts'

export type FeedState = 'connecting' | 'connected' | 'offline'
type Report = Omit<Flight, 'seen'>
const maxLine = 1024

function numberIn(raw: string, min: number, max: number) {
  const text = raw.trim()
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(text)) return undefined
  const n = Number(text)
  return n >= min && n <= max ? n : undefined
}

// BaseStation MSG uses 22 columns. Keep sparse updates sparse so a position
// report can never zero the previous speed, callsign or rate of climb.
export function parseSbs(line: string): Report | undefined {
  if (line.length > maxLine || /[^\x20-\x7e]/.test(line)) return
  const fields = line.split(',')
  if (fields.length !== 22 || fields[0] !== 'MSG' || !/^[1-8]$/.test(fields[1]!)) return
  const hex = fields[4]!.trim().toUpperCase()
  if (!/^[0-9A-F]{6}$/.test(hex)) return
  const name = fields[10]!.trim().toUpperCase()
  const callsign = /^[A-Z0-9][A-Z0-9 -]{0,7}$/.test(name) ? name : undefined
  const alt = numberIn(fields[11]!, -1500, 130000)
  const speed = numberIn(fields[12]!, 0, 6000)
  const track = numberIn(fields[13]!, 0, 360)
  const lat = numberIn(fields[14]!, -90, 90)
  const lon = numberIn(fields[15]!, -180, 180)
  const roc = numberIn(fields[16]!, -64000, 64000)
  return {
    hex,
    ...(callsign && { callsign }),
    ...(alt !== undefined && { alt }),
    ...(speed !== undefined && { speed }),
    ...(track !== undefined && { track: track % 360 }),
    ...(lat !== undefined && lon !== undefined && { lat, lon }),
    ...(roc !== undefined && { roc })
  }
}

// null skips the remainder of a long line. Never parse a valid-looking
// suffix of the rejected line as a fresh report on the next read.
export function readSbs(carry: string | null, chunk: Buffer) {
  const reports: Report[] = []
  let start = 0
  while (start < chunk.length) {
    const lf = chunk.indexOf(10, start)
    const end = lf === -1 ? chunk.length : lf
    if (carry !== null) {
      if (carry.length + end - start > maxLine) carry = null
      else carry += chunk.toString('latin1', start, end)
    }
    if (lf === -1) break
    if (carry) {
      const r = parseSbs(carry.endsWith('\r') ? carry.slice(0, -1) : carry)
      if (r) reports.push(r)
    }
    carry = ''
    start = lf + 1
  }
  return { carry, reports }
}

// Each retry gets fresh framing state and a new socket owned by its scope.
// Only the socket and parsed reports cross the Node boundary.
const connection = Effect.fn('Sbs.connect')(function* (
  address: ReturnType<typeof tcpAddress>,
  onReport: (r: Report) => Effect.Effect<void>,
  onState: (state: FeedState) => void
) {
  const socket = yield* Effect.acquireRelease(
    attempt('feed', () =>
      createConnection({ ...address, keepAlive: true, keepAliveInitialDelay: 30000 })
    ),
    (socket) =>
      Effect.sync(() => {
        socket.destroy()
      })
  )
  socket.setTimeout(5000, () => socket.destroy())
  socket.once('connect', () => {
    socket.setTimeout(0)
    onState('connected')
  })
  let carry: string | null = '',
    bytes = 0,
    rows = 0
  let window = yield* Clock.monotonicTimeNanos
  yield* NodeStream.fromReadable<Buffer, Fault>({
    evaluate: () => socket,
    onError: fault('feed'),
    closeOnDone: false,
    chunkSize: 1
  }).pipe(
    Stream.runForEach((chunk) =>
      Effect.gen(function* () {
        const now = yield* Clock.monotonicTimeNanos
        if (now - window >= 1_000_000_000n) {
          window = now
          bytes = rows = 0
        }
        bytes += chunk.length
        if (bytes > 1024 * 1024) return yield* failure('feed', 'SBS byte limit exceeded')
        const next = readSbs(carry, chunk)
        carry = next.carry
        rows += next.reports.length
        if (rows > 8192) return yield* failure('feed', 'SBS report limit exceeded')
        for (const report of next.reports) yield* onReport(report)
      })
    )
  )
})

export const consumeSbs = Effect.fn('Sbs.subscribe')(function* (
  endpoint: string,
  onReport: (r: Report) => Effect.Effect<void>,
  onState: (state: FeedState) => void
) {
  const address = yield* attempt('feed', () => tcpAddress(endpoint))
  let backoff = 500
  const observe = (r: Report) => {
    backoff = 500
    return onReport(r)
  }
  const watch = Effect.gen(function* () {
    onState('connecting')
    yield* connection(address, observe, onState).pipe(Effect.scoped, Effect.ignore)
    onState('offline')
    yield* Effect.sleep(backoff)
    backoff = Math.min(30000, backoff * 2)
  })
  yield* watch.pipe(Effect.forever, Effect.forkScoped)
})
