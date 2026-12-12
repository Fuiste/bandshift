import { createConnection, type Socket } from 'node:net'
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

// This optional receive-only connection has its own lifetime. It never
// opens a radio and never sends commands to the remote host.
export function consumeSbs(
  endpoint: string,
  onReport: (r: Report) => void,
  onState: (state: FeedState) => void
): () => void {
  const address = tcpAddress(endpoint)
  let stopped = false,
    backoff = 500
  let current: Socket | undefined, timer: NodeJS.Timeout | undefined
  function connect() {
    if (stopped) return
    onState('connecting')
    if (stopped) return
    const socket = createConnection({ ...address, keepAlive: true, keepAliveInitialDelay: 30000 })
    current = socket
    let carry: string | null = ''
    let window = performance.now(),
      bytes = 0,
      rows = 0
    socket.setTimeout(5000, () => socket.destroy())
    socket.once('connect', () => {
      socket.setTimeout(0)
      if (!stopped) onState('connected')
    })
    socket.on('data', (chunk: Buffer) => {
      if (stopped || socket.destroyed) return
      const now = performance.now()
      if (now - window >= 1000) {
        window = now
        bytes = rows = 0
      }
      bytes += chunk.length
      if (bytes > 1024 * 1024) {
        socket.destroy()
        return
      }
      const next = readSbs(carry, chunk)
      carry = next.carry
      rows += next.reports.length
      if (rows > 8192) {
        socket.destroy()
        return
      }
      if (next.reports.length) backoff = 500
      for (const report of next.reports) {
        if (stopped) return
        onReport(report)
      }
    })
    socket.on('error', () => socket.destroy())
    socket.once('close', () => {
      if (stopped) return
      timer = setTimeout(connect, backoff)
      backoff = Math.min(30000, backoff * 2)
      onState('offline')
    })
  }
  connect()
  return () => {
    stopped = true
    clearTimeout(timer)
    current?.destroy()
  }
}
