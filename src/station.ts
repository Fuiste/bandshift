import { Context, Data, Effect, Layer, ManagedRuntime, Semaphore } from 'effect'
import { consumeSbs } from './feed.ts'
import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { statSync } from 'node:fs'
import {
  appendEntry,
  parseCommand,
  plan,
  transition,
  rate,
  type Config,
  type Command,
  type Plan,
  type State,
  type Entry,
  type Change
} from './domain.ts'
import { history, openStore, openCapture, sigmfCenter, utc, type Store } from './store.ts'
import {
  reason,
  enumerate,
  connectRadio,
  sources,
  tcpAddress,
  type Link,
  type RtlDevice
} from './radio.ts'
import {
  detect,
  peaks,
  mergeFlights,
  updateTrack,
  type Sample,
  type Sensor,
  type Vessel
} from './signal.ts'

export type Snapshot = State & {
  vessels: readonly Vessel[]
  sensors: readonly Sensor[]
  feed: 'off' | 'connecting' | 'connected' | 'offline'
}
export type StationEvent =
  | Extract<Sample, { type: 'audio' | 'spectrum' }>
  | { type: 'status'; state: Snapshot }
  | { type: 'error'; message: string }
export class Fault extends Data.TaggedError('StationFault')<{ message: string }> {}
const fault = (error: unknown) => new Fault({ message: reason(error) })
const io = <A>(run: () => Promise<A>) => Effect.tryPromise({ try: run, catch: fault })
export type Options = {
  dir: string
  exe: string
  send: (e: StationEvent) => void
  shutdown: () => void
  clock?: () => number
  open?: typeof connectRadio
  scan?: typeof enumerate
}

const sameExceptHz = (a: Config, b: Config) =>
  a.source === b.source &&
  a.job === 'listen' &&
  a.mode === b.mode &&
  a.bw === b.bw &&
  a.direct === b.direct &&
  a.gain === b.gain &&
  a.squelch === b.squelch &&
  a.step === b.step &&
  a.mode !== 'NFM'
function session(options: Options, store: Store, initialDevices: readonly RtlDevice[]) {
  const { dir, exe, send, shutdown, clock = Date.now, open = connectRadio, scan = enumerate } = options
  let devices = initialDevices
  let link: Link | undefined, capture: ReturnType<typeof openCapture> | undefined
  let error: string | null = null,
    epoch = 0,
    frames = 0,
    drops = 0
  let flights: State['flights'] = [],
    bursts: State['bursts'] = [],
    vessels: readonly Vessel[] = [],
    sensors: readonly Sensor[] = []
  const plans = new Map<string, Plan>(),
    preRoll = history()
  let external: State['flights'] = []
  let feed: Snapshot['feed'] = 'off'
  let detachFeed: (() => void) | undefined
  const setFeed = (address: string) => {
    detachFeed?.()
    detachFeed = undefined
    external = []
    feed = 'off'
    if (address)
      detachFeed = consumeSbs(
        address,
        (f) => {
          external = updateTrack(external, { ...f, origin: 'sbs', seen: clock() }, 'hex')
        },
        (status) => {
          feed = status
        }
      )
  }
  setFeed(store.value.inputs.sbs)
  if (store.revision === 0 && devices.length === 1) {
    store.commit('input.detected', {
      config: { ...store.value.config, source: 'rtl:' + devices[0]!.index }
    })
  }
  const snapshot = (): Snapshot => {
    const now = clock()
    return {
      ...store.value,
      sources: sources(store.value.inputs, devices),
      revision: store.revision,
      running: !!link,
      device: link?.name ?? null,
      error,
      recording: capture?.info ?? null,
      feed,
      flights: mergeFlights(
        feed !== 'off' && store.value.config.source === 'demo' ? [] : flights,
        external,
        now
      ),
      bursts: bursts.filter((x) => now - x.at < 90000),
      vessels: vessels.filter((x) => now - x.seen < 900000),
      sensors: sensors.filter((x) => now - x.seen < 900000),
      frames,
      drops
    }
  }
  const broadcast = () => send({ type: 'status', state: snapshot() })
  const warn = (message: string) => {
    error = message
    send({ type: 'error', message })
  }
  const finish = () => {
    if (!capture) return {}
    const writer = capture
    capture = undefined
    return appendEntry(store.value, writer.finish())
  }
  const finalize = () => {
    if (capture) store.commit('capture.closed', finish())
  }
  const clear = () => {
    flights = []
    bursts = []
    vessels = []
    sensors = []
    preRoll.clear()
    frames = 0
    drops = 0
  }
  const release = async () => {
    const closing = link
    link = undefined
    epoch++
    try {
      finalize()
    } finally {
      await closing?.close()
      clear()
    }
  }
  const ingest = (sample: Sample) => {
    const cfg = store.value.config
    switch (sample.type) {
      case 'audio':
        preRoll.write(sample.pcm)
        send(sample)
        break
      case 'iq':
        break
      case 'adsb':
        flights = updateTrack(flights, { ...sample, origin: 'local', seen: clock() }, 'hex')
        break
      case 'ais':
        vessels = updateTrack(vessels, { ...sample, seen: clock() }, 'mmsi')
        break
      case 'sensor':
        sensors = updateTrack(sensors, { ...sample, seen: clock() }, 'id')
        break
      case 'spectrum': {
        let bins = sample.bins
        if (cfg.source === 'file' && cfg.hz !== store.value.inputs.fileHz) {
          const delta = Math.round(((cfg.hz - store.value.inputs.fileHz) * bins.length) / rate)
          const shifted = Buffer.alloc(bins.length)
          bins.copy(shifted, Math.max(0, -delta), Math.max(0, delta))
          bins = shifted
        }
        frames++
        if (cfg.job === 'hunt') bursts = detect(bursts, peaks(bins, cfg.hz, cfg.bw), clock())
        send({ ...sample, bins })
        break
      }
    }
    if (
      capture &&
      (sample.type === 'audio' || sample.type === 'iq') &&
      sample.type === capture.info.kind
    ) {
      try {
        capture.write(sample.type === 'iq' ? sample.data : sample.pcm)
      } catch (e) {
        if (sample.type === 'iq') {
          onLoss(epoch, reason(e))
        }
        warn(reason(e))
        try {
          finalize()
        } catch (err) {
          warn(reason(err))
        }
        broadcast()
      }
    }
  }
  let rawActive = false
  let onLoss: (id: number, message: string) => void = () => {}
  const start = async (cfg: Config, iq = false) => {
    const id = ++epoch
    const input = store.value.inputs
    let lost: string | undefined
    const initial: Sample[] = []
    const candidate = await open(
      exe,
      cfg,
      input,
      devices.find((d) => 'rtl:' + d.index === cfg.source),
      iq,
      (e) => {
        if (epoch !== id) return
        if (link) ingest(e)
        else if (initial.length < 128 && ['adsb', 'ais', 'sensor'].includes(e.type)) initial.push(e)
      },
      (message) => {
        lost = message
        onLoss(id, message)
      }
    )
    if (lost) {
      await candidate.close()
      throw Error(lost)
    }
    link = candidate
    rawActive = iq
    initial.forEach(ingest)
    return candidate.config
  }
  const change = async (to: Config, iq = false) => {
    const before = store.value.config,
      restore = !!link
    error = null
    try {
      if (link?.retune && !rawActive && !capture && !iq && sameExceptHz(before, to)) {
        await link.retune(to.hz)
        clear()
        return to
      }
      await release()
      return await start(to, iq)
    } catch (e) {
      const failure = reason(e)
      await release()
      if (restore) {
        try {
          await start(before)
          warn(failure + ' Previous receiver restored.')
        } catch (recovery) {
          warn(failure + ' Restore failed: ' + reason(recovery))
        }
      } else warn(failure)
      store.commit('receiver.fault', {})
      broadcast()
      throw Error(error ?? failure)
    }
  }
  async function execute(cmd: Command, key: string) {
    const payload = JSON.stringify(cmd)
    const receipt = store.receipt(key)
    if (receipt) {
      if (receipt.body !== payload) throw Error('Command id reused with different input')
      return { ...snapshot(), receipt: receipt.revision }
    }
    const commit = (patch: Change, kind: string = cmd.op) => {
      store.commit(kind, patch, key, payload)
      broadcast()
      return snapshot()
    }
    switch (cmd.op) {
      case 'status':
        return snapshot()
      case 'events':
        return store.events(cmd.after)
      case 'sources': {
        if (!link?.config.source.startsWith('rtl:')) devices = await scan(exe)
        return commit({}, 'sources.scanned')
      }
      case 'plan': {
        const result = plan(snapshot(), cmd.config, randomUUID())
        if (result._tag === 'Rejected') throw Error(result.reason)
        if (plans.size >= 128) plans.delete(plans.keys().next().value!)
        plans.set(result.plan.id, result.plan)
        return result.plan
      }
      case 'apply': {
        const p = plans.get(cmd.id)
        if (
          !p ||
          p.revision !== store.revision ||
          (cmd.revision !== undefined && cmd.revision !== p.revision)
        )
          throw Error('Unknown or stale plan. Re-plan against current station state.')
        plans.delete(p.id)
        store.commit('receiver.requested', {})
        const next = await change(p.config)
        try {
          return commit(transition(store.value, next), 'receiver.tuned')
        } catch (e) {
          await release()
          throw e
        }
      }
      case 'shutdown':
      case 'stop': {
        await release()
        error = null
        if (cmd.op === 'shutdown') setTimeout(shutdown, 120)
        return commit({})
      }
      case 'inputs': {
        const { op, ...updates } = cmd
        const old = store.value.inputs,
          next = { ...old, ...updates }
        if (next.tcp) tcpAddress(next.tcp)
        if (next.sbs) tcpAddress(next.sbs)
        if (next.file && (old.file !== next.file || old.fileHz !== next.fileHz)) {
          if (!isAbsolute(next.file) || !statSync(next.file).isFile())
            throw Error('Select a local I/Q capture file')
          next.fileHz = sigmfCenter(next.file) ?? next.fileHz
        }
        const active = link?.config.source
        if (
          (active === 'file' && (old.file !== next.file || old.fileHz !== next.fileHz)) ||
          (active === 'tcp' && old.tcp !== next.tcp) ||
          (active === 'soapy' && old.soapy !== next.soapy)
        )
          throw Error('Stop this receiver before reconfiguring its input.')
        if (old.sbs !== next.sbs) setFeed(next.sbs)
        return commit({ inputs: next })
      }
      case 'center':
        if (Math.abs(cmd.lat) > 85 || Math.abs(cmd.lon) > 180) throw Error('Invalid map center')
        return commit({ center: { lat: cmd.lat, lon: cmd.lon } })
      case 'bank':
        if (cmd.revision !== undefined && cmd.revision !== store.revision)
          throw Error('Stale memory set. Preview again.')
        return commit({ bank: cmd.bank })
      case 'pin': {
        const { op, ...data } = cmd
        const entry: Entry = {
          ...data,
          id: randomUUID(),
          kind: data.mode === 'ADSB' ? 'Track' : 'Marker',
          time: utc(clock())
        }
        return commit(appendEntry(store.value, entry))
      }
      case 'clip': {
        const samples = preRoll.snapshot()
        if (!link || !samples.length) throw Error('No received audio in the buffer')
        const writer = openCapture(dir, store.value.config, 'audio', clock())
        try {
          writer.write(samples)
        } catch (e) {
          writer.finish()
          throw e
        }
        return commit(appendEntry(store.value, writer.finish()))
      }
      case 'record': {
        const cfg = store.value.config
        if (cmd.kind === 'stop') {
          if (!capture) throw Error('No active recording')
          const iq = capture.info.kind === 'iq'
          const result = commit(finish(), 'capture.closed')
          if (iq && link) {
            await change(cfg)
            broadcast()
            return snapshot()
          }
          return result
        }
        if (!link) throw Error('Start a receiver before recording')
        if (capture) throw Error('Already recording')
        if (cmd.kind === 'audio' && cfg.job !== 'listen')
          throw Error('This job has no demodulated audio')
        if (cmd.kind === 'iq') {
          if (cfg.source === 'file' || cfg.source === 'demo')
            throw Error('Raw I/Q recording requires a live receiver')
          await change(cfg, true)
        }
        try {
          capture = openCapture(
            dir,
            cfg,
            cmd.kind,
            clock(),
            cfg.source === 'file' ? store.value.inputs.fileHz : cfg.hz
          )
        } catch (cause) {
          if (cmd.kind === 'iq') await change(cfg)
          throw cause
        }
        return commit({}, 'capture.started')
      }
    }
  }
  return {
    execute,
    release: async () => {
      detachFeed?.()
      await release()
    },
    broadcast,
    drop: () => {
      drops++
    },
    onLoss: (handler: typeof onLoss) => {
      onLoss = handler
    },
    recover: async (id: number, message: string) => {
      if (epoch !== id) return
      await release()
      if (message === 'Replay complete') error = null
      else warn(message)
      store.commit(message === 'Replay complete' ? 'replay.ended' : 'input.lost', {})
      broadcast()
    }
  }
}

const makeStation = (o: Options) =>
  Effect.gen(function* () {
    const db = yield* Effect.acquireRelease(
      Effect.try({ try: () => openStore(o.dir), catch: fault }),
      (x) => Effect.sync(() => x.close())
    )
    const devices = yield* io(() => (o.scan ?? enumerate)(o.exe)).pipe(
      Effect.catch((e) => {
        o.send({ type: 'error', message: e.message })
        return Effect.succeed([])
      })
    )
    const core = yield* Effect.acquireRelease(
      Effect.sync(() => session(o, db, devices)),
      (s) => Effect.promise(s.release)
    )
    const gate = yield* Semaphore.make(1)
    const exclusive = gate.withPermits(1)
    core.onLoss((id, message) => Effect.runFork(exclusive(io(() => core.recover(id, message)))))
    const execute = (input: unknown, key: string) =>
      exclusive(
        Effect.gen(function* () {
          const command = yield* Effect.try({ try: () => parseCommand(input), catch: fault })
          return yield* io(() => core.execute(command, key))
        })
      )
    return { execute, drop: core.drop, broadcast: core.broadcast }
  })
export class Station extends Context.Service<Station, Effect.Success<ReturnType<typeof makeStation>>>()(
  'bandshift/Station'
) {}
export function runtime(options: Options) {
  const rt = ManagedRuntime.make(Layer.effect(Station, makeStation(options)))
  return {
    request: (command: unknown, id: string = randomUUID()) =>
      rt.runPromise(Effect.flatMap(Station, (s) => s.execute(command, id))),
    service: () => rt.runPromise(Station),
    dispose: () => rt.dispose()
  }
}
