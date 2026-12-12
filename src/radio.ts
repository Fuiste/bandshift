import { spawn, execFile } from 'node:child_process'
import { existsSync, createReadStream, statSync } from 'node:fs'
import { isAbsolute, join, basename } from 'node:path'
import { createConnection } from 'node:net'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import type { Writable } from 'node:stream'
import { type Config, type Inputs, type Source, rate } from './domain.ts'
import { bench, type Sample } from './signal.ts'

const first = (paths: (string | undefined)[]) =>
  paths.find((p): p is string => !!p && isAbsolute(p) && existsSync(p))
const programs = join(process.env.LOCALAPPDATA ?? '', 'Programs')
const tcpLabel = 'rtl_tcp · requested frequency unverified'
export const libraries = () => ({
  rtl: first([
    process.env.BANDSHIFT_RTL_DLL,
    join(programs, 'SDRPlusPlus', 'rtlsdr.dll'),
    join(programs, 'ADSB1090', 'rtlsdr.dll'),
    join(process.env.ProgramFiles ?? '', 'SDRPlusPlus', 'rtlsdr.dll'),
    join(process.env.LOCALAPPDATA ?? '', 'Bandshift', 'drivers', 'rtlsdr.dll')
  ]),
  soapy: first([
    process.env.BANDSHIFT_SOAPY_DLL,
    join(process.env.ProgramFiles ?? '', 'PothosSDR', 'bin', 'SoapySDR.dll')
  ])
})
export type RtlDevice = { name: string; index: number; serial: string }
export async function enumerate(exe: string): Promise<RtlDevice[]> {
  const lib = libraries().rtl
  if (!lib || !existsSync(exe)) return []
  const { stdout } = await promisify(execFile)(exe, ['--list', '--source', 'rtl', '--dll', lib], {
    windowsHide: true,
    timeout: 6000
  })
  return stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((r) => r.type === 'device')
}
export function sources(input: Inputs, devices: readonly RtlDevice[]): Source[] {
  const demo = { rate, hf: true, available: true, min: 100000, max: 4200000000 }
  const file = existsSync(input.file)
  const rtl = devices.map((r) => ({
    ...demo,
    id: 'rtl:' + r.index,
    name: r.name.startsWith('Nooelec') ? 'Nooelec' : 'RTL-SDR',
    model: r.name.replace(/^Nooelec /, ''),
    driver: 'RTL-SDR',
    type: 'USB',
    max: 1750000000
  }))
  return [
    ...rtl,
    ...(!rtl.length
      ? [
          {
            ...demo,
            id: 'rtl:0',
            name: 'RTL-SDR',
            model: libraries().rtl ? 'No device' : 'Driver missing',
            driver: 'RTL-SDR',
            type: 'USB',
            available: false
          }
        ]
      : []),
    {
      ...demo,
      id: 'soapy',
      name: 'SoapySDR',
      model: input.soapy || 'Default input',
      type: 'USB',
      driver: 'SoapySDR',
      available: !!libraries().soapy
    },
    {
      ...demo,
      id: 'tcp',
      name: 'Remote',
      model: input.tcp,
      type: 'TCP',
      driver: tcpLabel,
      hf: false,
      min: 24000000,
      max: 1750000000,
      available: !!input.tcp
    },
    {
      ...demo,
      id: 'file',
      name: 'I/Q file',
      model: basename(input.file) || 'Select a file',
      type: 'Replay',
      driver: 'UC8',
      available: file,
      min: Math.max(1, input.fileHz - 1100000),
      max: input.fileHz + 1100000
    },
    { ...demo, id: 'demo', name: 'Demo', model: 'Signal generator', driver: 'Synthetic', type: 'Bench' }
  ]
}
export type Link = Readonly<{
  name: string
  config: Config
  close: () => Promise<void>
  retune?: (hz: number) => Promise<void>
}>
type Deliver = (event: Sample) => void
export const reason = (e: unknown) => (e instanceof Error ? e.message : String(e))
function replaySize(file: string) {
  const stat = statSync(file)
  if (!stat.isFile() || stat.size % 2)
    throw Error('Expected interleaved unsigned 8-bit complex I/Q at 2.4 MS/s.')
  // The worker emits one spectrum frame per 50 ms of complex samples.
  if (stat.size < (2 * rate) / 20)
    throw Error(
      'Replay too short for a spectrum frame. Provide at least 240,000 bytes (50 ms at 2.4 MS/s).'
    )
  return stat.size
}
async function fileFeed(file: string, size: number, dest: Writable, signal: AbortSignal) {
  let total = 0,
    bytes = 0,
    origin = performance.now()
  // A capture boundary is a discontinuity. Never wrap the decoder's state
  // across EOF, and ignore any new samples appended while replaying.
  for await (const data of createReadStream(file, { highWaterMark: 96000, end: size - 1, signal })) {
    if (signal.aborted) return
    if (!dest.write(data)) await once(dest, 'drain', { signal })
    total += data.length
    bytes += data.length
    const wait = origin + (bytes * 500) / rate - performance.now()
    if (wait > 0) await delay(wait, null, { signal })
    if (wait < -250) {
      origin = performance.now()
      bytes = 0
    }
  }
  if (total !== size) throw Error('Replay file was truncated during playback.')
}
export const tcpAddress = (addr: string) => {
  const m = /^([a-z0-9.-]+):(\d{1,5})$/i.exec(addr)
  if (!m || !Number(m[2]) || Number(m[2]) > 65535) throw Error('Use a hostname:port or IPv4:port.')
  return { host: m[1]!, port: Number(m[2]) }
}
export const tcpSettings = (c: Config) => {
  const pairs = [
    [2, rate],
    [1, c.hz],
    [3, c.gain === null ? 0 : 1],
    ...(c.gain === null ? [] : [[4, Math.round(c.gain * 10)]])
  ]
  return Buffer.concat(
    pairs.map(([code, arg]) => {
      const b = Buffer.alloc(5)
      b[0] = code!
      b.writeUInt32BE(arg!, 1)
      return b
    })
  )
}
async function remoteFeed(c: Config, tcp: string, dest: Writable, signal: AbortSignal) {
  const socket = createConnection({ ...tcpAddress(tcp), signal })
  socket.setTimeout(5000, () => socket.destroy(new Error('rtl_tcp timed out')))
  const head = Buffer.alloc(12)
  const settleMs = 100
  let received = 0,
    discarded = 0,
    settleUntil = 0,
    settleBytes = 0
  for await (let data of socket) {
    if (received < head.length) {
      const taken = data.copy(head, received)
      received += taken
      if (received < head.length) continue
      if (!head.subarray(0, 4).equals(Buffer.from('RTL0'))) throw Error('Expected an rtl_tcp header')
      socket.write(tcpSettings(c))
      // Everything in this read predates our tuning request. Also discard
      // 100 ms of incoming samples and any backlog received in that time.
      // rtl_tcp never confirms when the requested center takes effect.
      discarded = data.length - taken
      settleBytes = discarded + (2 * rate * settleMs) / 1000
      settleUntil = performance.now() + settleMs
      continue
    }
    if (settleUntil) {
      const offset = discarded
      discarded += data.length
      if (discarded <= settleBytes || performance.now() < settleUntil) continue
      // A TCP read can end between I and Q. Resume on an even byte.
      const first = Math.max(offset, settleBytes)
      const skip = first + (first % 2) - offset
      if (skip === data.length) continue
      data = data.subarray(skip)
      settleUntil = 0
    }
    if (!dest.write(data)) await once(dest, 'drain', { signal })
  }
  if (!signal.aborted) throw Error('rtl_tcp disconnected')
}
export async function connectRadio(
  exe: string,
  c: Config,
  input: Inputs,
  device: RtlDevice | undefined,
  iq: boolean,
  deliver: Deliver,
  failed: (msg: string) => void
): Promise<Link> {
  if (c.source === 'demo') {
    if (iq) throw Error('The demo generates spectra, not raw samples.')
    const stop = bench(c, deliver)
    return { name: 'Signal generator', config: c, close: async () => stop() }
  }
  const driver = c.source.startsWith('rtl:') ? 'rtl' : c.source === 'soapy' ? 'soapy' : 'stdin'
  const lib = driver === 'stdin' ? null : libraries()[driver]
  if (driver !== 'stdin' && !lib) throw Error('No driver library found.')
  if (driver === 'rtl' && !device) throw Error('Receiver missing. Rescan and select a receiver.')
  const size = c.source === 'file' ? replaySize(input.file) : undefined
  const args = [
    '--source',
    driver,
    '--mode',
    c.mode,
    '--freq',
    String(c.hz),
    '--bandwidth',
    String(c.bw),
    '--direct',
    c.direct ? '2' : '0',
    '--gain',
    c.gain === null ? 'auto' : String(c.gain),
    '--squelch',
    String(c.squelch)
  ]
  if (lib) args.push('--dll', lib)
  if (device && driver === 'rtl') args.push('--index', String(device.index), '--serial', device.serial)
  if (driver === 'soapy') args.push('--args', input.soapy)
  if (c.source === 'file') args.push('--offset', String(c.hz - input.fileHz))
  if (iq) args.push('--iq')
  const proc = spawn(exe, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  const abort = new AbortController()
  let closing = false,
    ready = false,
    replayEnded = false,
    exited = false,
    last = '',
    error = '',
    reported = false
  const opened = Promise.withResolvers<Link>()
  const finished = Promise.withResolvers<void>()
  let tuned: ReturnType<typeof Promise.withResolvers<number>> | undefined
  function fault(msg: string) {
    if (closing || reported) return
    reported = true
    error = msg
    if (!ready) opened.reject(new Error(msg))
    else failed(msg)
    tuned?.reject(new Error(msg))
    void close()
  }
  async function close() {
    if (!closing) {
      closing = true
      abort.abort()
      if (!exited) {
        if (driver !== 'stdin') proc.stdin.write('stop\n')
        proc.stdin.end()
        const kill = setTimeout(() => proc.kill(), 1500)
        await finished.promise
        clearTimeout(kill)
      }
    }
    await finished.promise
  }
  async function retune(hz: number) {
    tuned = Promise.withResolvers<number>()
    const ack = tuned,
      timeout = setTimeout(() => ack.reject(new Error('Missing retune acknowledgement')), 2500)
    proc.stdin.write('freq ' + hz + '\n')
    try {
      if ((await ack.promise) !== hz) throw Error('Tuning mismatch')
    } finally {
      clearTimeout(timeout)
      tuned = undefined
    }
  }
  proc.on('error', (e) => fault(e.message))
  proc.stdin.on('error', (e) => fault(e.message))
  proc.stderr.on('data', (d) => {
    last = (last + d.toString()).slice(-400)
  })
  proc.on('close', (code) => {
    exited = true
    finished.resolve()
    // Child close follows stdout drain, including final partial I/Q and PCM.
    if (replayEnded && ready && code === 0) {
      if (!closing && !reported) failed('Replay complete')
      return
    }
    fault(error || last.trim() || 'DSP exited ' + code)
  })
  const lines = createInterface({ input: proc.stdout })
  lines.on('error', (e) => fault(e.message))
  let identity: Link | undefined
  lines.on('line', (line) => {
    if (closing) return
    try {
      const m = JSON.parse(line)
      switch (m.type) {
        case 'error':
          fault(m.message)
          return
        case 'ready': {
          if (m.frequency !== c.hz || m.sampleRate !== rate) throw Error('Device settings mismatch')
          const config = {
            ...c,
            gain: driver !== 'stdin' && typeof m.gain === 'number' ? m.gain : c.gain
          }
          identity = {
            name: driver === 'stdin' ? (c.source === 'tcp' ? tcpLabel : 'I/Q file') : m.name,
            config,
            close,
            retune: driver === 'stdin' ? undefined : retune
          }
          return
        }
        case 'tuned':
          tuned?.resolve(m.frequency)
          return
        case 'spectrum':
          if (!ready && identity) {
            ready = true
            opened.resolve(identity)
          }
          deliver({ type: 'spectrum', bins: Buffer.from(m.bins, 'base64'), peak: m.peak })
          return
        case 'audio':
          deliver({ type: 'audio', pcm: Buffer.from(m.pcm, 'base64') })
          return
        case 'iq':
          deliver({ type: 'iq', data: Buffer.from(m.data, 'base64') })
          return
        case 'adsb':
        case 'ais':
        case 'sensor':
          deliver(m)
          return
      }
    } catch (e) {
      fault(reason(e))
    }
  })
  if (driver === 'stdin') {
    const feed =
      size === undefined
        ? remoteFeed(c, input.tcp, proc.stdin, abort.signal)
        : fileFeed(input.file, size, proc.stdin, abort.signal).then(() => {
            if (abort.signal.aborted) return
            replayEnded = true
            proc.stdin.end()
          })
    feed.catch((e) => fault(reason(e)))
  }
  const timer = setTimeout(() => fault('Timeout waiting for the first spectrum frame.'), 9000)
  try {
    return await opened.promise
  } catch (e) {
    await close()
    throw e
  } finally {
    clearTimeout(timer)
  }
}
