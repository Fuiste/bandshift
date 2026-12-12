import * as ByteSize from 'effect/ByteSize'
import * as Clock from 'effect/Clock'
import * as Context from 'effect/Context'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'
import * as S from 'effect/Schema'
import type * as Scope from 'effect/Scope'
import * as Stream from 'effect/Stream'
import * as ChildProcess from 'effect/process/ChildProcess'
import * as NodeChildProcessSpawner from '@effect/platform-node/NodeChildProcessSpawner'
import * as NodePath from '@effect/platform-node/NodePath'
import * as NodeStream from '@effect/platform-node/NodeStream'
import { attempt, failure, fault, reason, type Fault } from './fault.ts'
export { reason } from './fault.ts'
import { spawn } from 'node:child_process'
import { isAbsolute, join, basename } from 'node:path'
import { createConnection } from 'node:net'
import { createInterface } from 'node:readline'
import type { Writable } from 'node:stream'
import { type Config, type Inputs, type Source, Flight, Vessel, Sensor, rate } from './domain.ts'
import { bench, type Sample } from './signal.ts'

const first = Effect.fn('Radio.findFile')(function* (paths: (string | undefined)[]) {
  const fs = yield* FileSystem.FileSystem
  for (const path of paths) {
    if (
      path &&
      isAbsolute(path) &&
      (yield* fs.exists(path).pipe(Effect.catch(() => Effect.succeed(false))))
    )
      return path
  }
})
const programs = join(process.env.LOCALAPPDATA ?? '', 'Programs')
const tcpLabel = 'rtl_tcp · requested frequency unverified'
export const libraries = Effect.gen(function* () {
  return {
    rtl: yield* first([
      process.env.BANDSHIFT_RTL_DLL,
      join(programs, 'SDRPlusPlus', 'rtlsdr.dll'),
      join(programs, 'ADSB1090', 'rtlsdr.dll'),
      join(process.env.ProgramFiles ?? '', 'SDRPlusPlus', 'rtlsdr.dll'),
      join(process.env.LOCALAPPDATA ?? '', 'Bandshift', 'drivers', 'rtlsdr.dll')
    ]),
    soapy: yield* first([
      process.env.BANDSHIFT_SOAPY_DLL,
      join(process.env.ProgramFiles ?? '', 'PothosSDR', 'bin', 'SoapySDR.dll')
    ])
  }
})

export const availability = Effect.fn('Radio.availability')(function* (input: Inputs) {
  const drivers = yield* libraries
  const file = yield* first([input.file])
  return { rtl: !!drivers.rtl, soapy: !!drivers.soapy, file: !!file }
})
const device = S.Struct({ name: S.String, index: S.Int, serial: S.String })
export type RtlDevice = typeof device.Type
const decodeDevice = S.decodeUnknownEffect(S.fromJsonString(device))
export const scanWorker = Effect.fn('Radio.scanWorker')(
  function* (exe: string, lib: string) {
    const child = yield* ChildProcess.make(exe, ['--list', '--source', 'rtl', '--dll', lib], {
      windowsHide: true,
      stdin: 'ignore',
      stderr: 'ignore',
      forceKillAfter: 500
    })
    let size = 0
    const chunks = yield* child.stdout.pipe(
      Stream.tap((chunk) => {
        size += chunk.length
        return size > 256 * 1024
          ? Effect.fail(failure('driver', 'Device list exceeds 256 KiB'))
          : Effect.void
      }),
      Stream.runCollect
    )
    const code = yield* child.exitCode
    const text = Buffer.concat(chunks).toString('utf8')
    if (code !== 0) {
      const error = readMessage(text)
      const message =
        error._tag === 'Success' && error.value.type === 'error'
          ? error.value.message.slice(0, 400)
          : 'Device scan exited ' + code
      return yield* failure('driver', message)
    }
    return yield* Effect.forEach(text.split(/\r?\n/).filter(Boolean), (line) => decodeDevice(line))
  },
  Effect.timeoutOrElse({
    duration: 6000,
    orElse: () => Effect.fail(failure('driver', 'Device scan timed out'))
  }),
  Effect.scoped,
  Effect.provide(NodeChildProcessSpawner.layer.pipe(Layer.provide(NodePath.layer))),
  Effect.mapError(fault('driver'))
)
export const enumerate = Effect.fn('Radio.enumerate')(function* (exe: string) {
  const lib = (yield* libraries).rtl
  if (!lib || !(yield* first([exe]))) return []
  return yield* scanWorker(exe, lib)
})
export function sources(
  input: Inputs,
  devices: readonly RtlDevice[],
  available: Effect.Success<ReturnType<typeof availability>>
): Source[] {
  const demo = { rate, hf: true, available: true, min: 100000, max: 4200000000 }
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
            model: available.rtl ? 'No device' : 'Driver missing',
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
      available: available.soapy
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
      available: available.file,
      min: Math.max(1, input.fileHz - 1100000),
      max: input.fileHz + 1100000
    },
    { ...demo, id: 'demo', name: 'Demo', model: 'Signal generator', driver: 'Synthetic', type: 'Bench' }
  ]
}

export type Link = Readonly<{
  name: string
  config: Config
  retune?: (hz: number) => Effect.Effect<void, Fault>
}>
type Deliver = (sample: Sample) => void
const replaySize = Effect.fn('Radio.measureFile')(function* (file: string) {
  const fs = yield* FileSystem.FileSystem
  const stat = yield* fs.stat(file).pipe(Effect.mapError(fault('driver')))
  const size = Number(ByteSize.toBigInt(stat.size))
  if (stat.type !== 'File' || !Number.isSafeInteger(size) || size % 2)
    return yield* failure('driver', 'Expected interleaved unsigned 8-bit complex I/Q at 2.4 MS/s.')
  if (size < (2 * rate) / 20)
    return yield* failure(
      'driver',
      'Replay too short for a spectrum frame. Provide at least 240,000 bytes (50 ms at 2.4 MS/s).'
    )
  return size
})

// The callback waits for the pipe to flush this block, bounding queued I/Q.
const write = (target: Writable, data: Uint8Array | string) =>
  Effect.callback<void, Fault>((resume) => {
    try {
      target.write(data, (error) => resume(error ? Effect.fail(fault('driver')(error)) : Effect.void))
    } catch (error) {
      resume(Effect.fail(fault('driver')(error)))
    }
  })

const monotonicMillis = Effect.map(Clock.monotonicTimeNanos, (time) => Number(time) / 1e6)

const fileFeed = Effect.fn('Radio.replay')(function* (file: string, size: number, dest: Writable) {
  const fs = yield* FileSystem.FileSystem
  let total = 0,
    bytes = 0,
    origin = yield* monotonicMillis
  yield* fs.stream(file, { chunkSize: 96000, bytesToRead: ByteSize.bytes(size) }).pipe(
    Stream.mapError(fault('driver')),
    Stream.runForEach((data) =>
      Effect.gen(function* () {
        yield* write(dest, data)
        total += data.length
        bytes += data.length
        const now = yield* monotonicMillis
        const wait = origin + (bytes * 500) / rate - now
        if (wait > 0) yield* Effect.sleep(wait)
        if (wait < -250) {
          origin = now
          bytes = 0
        }
      })
    )
  )
  if (total !== size) return yield* failure('driver', 'Replay file was truncated during playback.')
})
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

const remoteFeed = Effect.fn('Radio.tcp')(function* (c: Config, tcp: string, dest: Writable) {
  const socket = yield* attempt('driver', () => createConnection(tcpAddress(tcp)))
  socket.setTimeout(5000, () => socket.destroy(new Error('rtl_tcp timed out')))
  const head = Buffer.alloc(12)
  const settleMs = 100
  let received = 0,
    discarded = 0,
    settleUntil = 0,
    settleBytes = 0

  yield* NodeStream.fromReadable<Buffer, Fault>({
    evaluate: () => socket,
    onError: fault('driver'),
    chunkSize: 1
  }).pipe(
    Stream.runForEach((data) =>
      Effect.gen(function* () {
        if (received < head.length) {
          const taken = data.copy(head, received)
          received += taken
          if (received < head.length) return
          if (!head.subarray(0, 4).equals(Buffer.from('RTL0')))
            return yield* failure('driver', 'Expected an rtl_tcp header')
          yield* write(socket, tcpSettings(c))
          // Everything in this read predates our tuning request. Also discard
          // 100 ms of incoming samples and any backlog received in that time.
          // rtl_tcp never confirms when the requested center takes effect.
          discarded = data.length - taken
          settleBytes = discarded + (2 * rate * settleMs) / 1000
          settleUntil = (yield* monotonicMillis) + settleMs
          return
        }
        if (settleUntil) {
          const offset = discarded
          discarded += data.length
          if (discarded <= settleBytes || (yield* monotonicMillis) < settleUntil) return
          // A TCP read can end between I and Q. Resume on an even byte.
          const first = Math.max(offset, settleBytes)
          const skip = first + (first % 2) - offset
          if (skip === data.length) return
          data = data.subarray(skip)
          settleUntil = 0
        }

        yield* write(dest, data)
      })
    )
  )
  return yield* failure('driver', 'rtl_tcp disconnected')
})

// Decode inline at the high-rate readline boundary. A malformed worker
// message terminates this session without throwing out of the callback.
const readMessage = S.decodeUnknownExit(
  S.fromJsonString(
    S.Union([
      S.Struct({
        type: S.Literal('ready'),
        name: S.String,
        frequency: S.Int,
        sampleRate: S.Int,
        gain: S.Union([S.Finite, S.Literal('auto'), S.Null])
      }),
      S.Struct({ type: S.Literal('tuned'), frequency: S.Int }),
      S.Struct({ type: S.Literal('error'), message: S.String }),
      S.Struct({ type: S.Literal('spectrum'), bins: S.String, peak: S.Finite }),
      S.Struct({ type: S.Literal('audio'), pcm: S.String }),
      S.Struct({ type: S.Literal('iq'), data: S.String }),
      S.Struct({ ...Flight.fields, seen: S.optional(S.Finite), type: S.Literal('adsb') }),
      S.Struct({ ...Vessel.fields, seen: S.optional(S.Finite), type: S.Literal('ais') }),
      S.Struct({ ...Sensor.fields, seen: S.optional(S.Finite), type: S.Literal('sensor') })
    ])
  )
)

type Driver = (
  exe: string,
  c: Config,
  input: Inputs,
  device: RtlDevice | undefined,
  iq: boolean,
  deliver: Deliver,
  failed: (message: string) => void
) => Effect.Effect<Link, Fault, Scope.Scope | FileSystem.FileSystem>

export const connectRadio: Driver = Effect.fn('Radio.open')(
  function* (exe, c, input, device, iq, deliver, failed) {
    if (c.source === 'demo') {
      if (iq) return yield* failure('driver', 'The demo generates spectra, not raw samples.')
      const tick = bench(c, deliver)
      yield* Effect.sleep(20).pipe(Effect.andThen(Effect.sync(tick)), Effect.forever, Effect.forkScoped)
      return { name: 'Signal generator', config: c }
    }
    const driver = c.source.startsWith('rtl:') ? 'rtl' : c.source === 'soapy' ? 'soapy' : 'stdin'
    const lib = driver === 'stdin' ? null : (yield* libraries)[driver]
    if (driver !== 'stdin' && !lib) return yield* failure('driver', 'No driver library found.')
    if (driver === 'rtl' && !device)
      return yield* failure('driver', 'Receiver missing. Rescan and select a receiver.')
    const size = c.source === 'file' ? yield* replaySize(input.file) : undefined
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
    if (device && driver === 'rtl')
      args.push('--index', String(device.index), '--serial', device.serial)
    if (driver === 'soapy') args.push('--args', input.soapy)
    if (c.source === 'file') args.push('--offset', String(c.hz - input.fileHz))
    if (iq) args.push('--iq')

    const opened = yield* Deferred.make<Link, Fault>()
    const finished = yield* Deferred.make<void>()
    let tuning: Deferred.Deferred<number, Fault> | undefined
    let closing = false,
      reported = false,
      ended = false,
      last = ''
    let identity: Link | undefined

    // Native callbacks only complete Deferreds or enqueue events. All worker
    // ownership, timeouts and input fibers belong to this receiver scope.
    function lost(message: string) {
      if (closing || reported) return
      reported = true
      const error = Effect.fail(failure('driver', message))
      if (!Deferred.doneUnsafe(opened, error)) failed(message)
      if (tuning) Deferred.doneUnsafe(tuning, error)
    }
    const proc = yield* Effect.acquireRelease(
      attempt('driver', () => {
        const child = spawn(exe, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
        child.on('error', (e) => lost(e.message))
        child.stdin.on('error', (e) => lost(e.message))
        child.stderr.on('data', (data) => {
          last = (last + data.toString()).slice(-400)
        })
        child.once('close', (code) => {
          Deferred.doneUnsafe(finished, Effect.void)
          if (ended && code === 0) lost('Replay complete')
          else lost(last.trim() || 'DSP exited ' + code)
        })
        return child
      }),
      (child) =>
        Effect.gen(function* () {
          closing = true
          if (yield* Deferred.isDone(finished)) return
          if (!child.stdin.writableEnded) child.stdin.end(driver === 'stdin' ? '' : 'stop\n')
          const done = yield* Deferred.await(finished).pipe(Effect.timeoutOption(1500))
          if (done._tag === 'None') {
            child.kill()
            yield* Deferred.await(finished).pipe(Effect.timeoutOption(1500))
          }
        })
    )
    const retune = Effect.fn('Radio.retune')(function* (hz: number) {
      const ack = yield* Deferred.make<number, Fault>()
      tuning = ack
      try {
        yield* write(proc.stdin, 'freq ' + hz + '\n')
        const actual = yield* Deferred.await(ack).pipe(
          Effect.timeoutOrElse({
            duration: 2500,
            orElse: () => Effect.fail(failure('driver', 'Missing retune acknowledgement'))
          })
        )
        if (actual !== hz) return yield* failure('driver', 'Tuning mismatch')
      } finally {
        tuning = undefined
      }
    })
    const lines = createInterface({ input: proc.stdout })
    lines.on('error', (e) => lost(e.message))
    lines.on('line', (line) => {
      if (closing || reported) return
      try {
        const frame = readMessage(line)
        if (frame._tag === 'Failure') return lost('Invalid DSP worker message')
        const m = frame.value
        switch (m.type) {
          case 'error':
            return lost(m.message)
          case 'ready':
            if (m.frequency !== c.hz || m.sampleRate !== rate) return lost('Device settings mismatch')
            identity = {
              name: driver === 'stdin' ? (c.source === 'tcp' ? tcpLabel : 'I/Q file') : m.name,
              config: {
                ...c,
                gain: driver !== 'stdin' && typeof m.gain === 'number' ? m.gain : c.gain
              },
              retune: driver === 'stdin' ? undefined : retune
            }
            return
          case 'tuned':
            if (tuning) Deferred.doneUnsafe(tuning, Effect.succeed(m.frequency))
            return
          case 'spectrum':
            if (!identity) return lost('Spectrum before device identification')
            if (!Deferred.isDoneUnsafe(opened)) Deferred.doneUnsafe(opened, Effect.succeed(identity))
            return deliver({ ...m, bins: Buffer.from(m.bins, 'base64') })
          case 'audio':
            return deliver({ ...m, pcm: Buffer.from(m.pcm, 'base64') })
          case 'iq':
            return deliver({ ...m, data: Buffer.from(m.data, 'base64') })
          case 'adsb':
          case 'ais':
          case 'sensor':
            return deliver(m)
        }
      } catch (error) {
        lost(reason(error))
      }
    })
    if (driver === 'stdin') {
      const stream =
        size === undefined
          ? remoteFeed(c, input.tcp, proc.stdin)
          : fileFeed(input.file, size, proc.stdin).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  ended = true
                  proc.stdin.end()
                })
              )
            )
      yield* stream.pipe(
        Effect.catch((e) => Effect.sync(() => lost(e.message))),
        Effect.forkScoped
      )
    }
    return yield* Deferred.await(opened).pipe(
      Effect.timeoutOrElse({
        duration: 9000,
        orElse: () => Effect.fail(failure('driver', 'Timeout waiting for the first spectrum frame.'))
      })
    )
  }
)

export class Radio extends Context.Service<
  Radio,
  {
    readonly open: Driver
    readonly scan: (exe: string) => Effect.Effect<readonly RtlDevice[], Fault, FileSystem.FileSystem>
  }
>()('bandshift/Radio') {}
export const radioLayer = Layer.succeed(Radio, { open: connectRadio, scan: enumerate })
