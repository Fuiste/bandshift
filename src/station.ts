import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import * as Clock from 'effect/Clock'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'
import * as PubSub from 'effect/PubSub'
import * as Scope from 'effect/Scope'
import * as Stream from 'effect/Stream'
import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import {
  appendEntry,
  type Command,
  plan,
  transition,
  type Config,
  type Plan,
  type Flight,
  type Change
} from './domain.ts'
import type { Snapshot, StationEvent } from './contract.ts'
import { consumeSbs } from './feed.ts'
import { makeMailbox, type Notice } from './mailbox.ts'
import { attempt, failure, fault } from './fault.ts'
import { initial, observe, presentSample } from './observations.ts'
import { history, Store, storeLayer, openCapture, sigmfCenter, utc, type Capture } from './store.ts'
import { Radio, radioLayer, availability, sources, tcpAddress, type Link } from './radio.ts'
import { mergeFlights, updateTrack, type Sample } from './signal.ts'

export type { Snapshot, StationEvent } from './contract.ts'
export { Fault } from './fault.ts'
export type Options = { dir: string; exe: string }

type Active = { scope: Scope.Closeable; link: Link; raw: boolean; token: { epoch: number } }
type Recording = { scope: Scope.Closeable; writer: Capture }

const close = (scope: Scope.Closeable) => Scope.close(scope, Exit.void)
const invalid = (message: string) => failure('command', message)
const sameExceptHz = (a: Config, b: Config) =>
  a.source === b.source &&
  a.job === 'listen' &&
  a.mode === b.mode &&
  a.bw === b.bw &&
  a.direct === b.direct &&
  a.gain === b.gain &&
  a.squelch === b.squelch &&
  a.step === b.step

// Commands, driver reports and hardware failures all enter the same mailbox.
// One scoped fiber owns the following state. It never runs inside an HTTP
// request fiber, so closing a client cannot interrupt a partially applied tune.
export const makeStation = Effect.fn('Station.make')(function* ({ dir, exe }: Options) {
  const fs = yield* FileSystem.FileSystem
  const store = yield* Store
  const radio = yield* Radio
  const owner = yield* Effect.acquireRelease(Scope.make(), close)
  const events = yield* Effect.acquireRelease(PubSub.sliding<StationEvent>(256), PubSub.shutdown)
  const mailbox = yield* makeMailbox()
  const preRoll = history()
  const plans = new Map<string, Plan>()
  let active: Active | undefined
  let recording: Recording | undefined
  let feedScope: Scope.Closeable | undefined
  let feed: Snapshot['feed'] = 'off'
  let external: readonly Flight[] = []
  let received = initial
  let error: string | null = null
  let epoch = 0,
    feedEpoch = 0

  const publish = (event: StationEvent) => PubSub.publish(events, event).pipe(Effect.asVoid)
  const warn = Effect.fn('Station.warn')(function* (message: string) {
    error = message
    yield* publish({ type: 'error', message })
  })
  let devices = yield* radio.scan(exe).pipe(Effect.catch((e) => warn(e.message).pipe(Effect.as([]))))
  let available = yield* availability(store.value.inputs)
  if (store.revision === 0 && devices.length === 1) {
    yield* store.commit('input.detected', {
      config: { ...store.value.config, source: 'rtl:' + devices[0]!.index }
    })
  }

  const snapshot = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    return {
      ...store.value,
      ...received,
      sources: sources(store.value.inputs, devices, available),
      revision: store.revision,
      running: !!active,
      device: active?.link.name ?? null,
      recording: recording?.writer.info ?? null,
      error,
      feed,
      flights: mergeFlights(
        feed !== 'off' && store.value.config.source === 'demo' ? [] : received.flights,
        external,
        now
      ),
      bursts: received.bursts.filter((x) => now - x.at < 90000),
      vessels: received.vessels.filter((x) => now - x.seen < 900000),
      sensors: received.sensors.filter((x) => now - x.seen < 900000),
      drops: yield* mailbox.drops
    } satisfies Snapshot
  })
  const notify = Effect.flatMap(snapshot, (state) => publish({ type: 'status', state }))

  const setFeed = Effect.fn('Station.feed')(function* (address: string) {
    const id = ++feedEpoch
    if (feedScope) yield* close(feedScope)
    feedScope = undefined
    external = []
    feed = address ? 'connecting' : 'off'
    if (!address) return
    const scope = yield* Scope.fork(owner)
    yield* consumeSbs(
      address,
      (report) => mailbox.report(id, report),
      (state) => {
        mailbox.offerUnsafe({ kind: 'feed', epoch: id, state })
      }
    ).pipe(
      Scope.provide(scope),
      Effect.onError(() => close(scope))
    )
    feedScope = scope
  })
  yield* setFeed(store.value.inputs.sbs)

  const finish = Effect.fn('Station.finishCapture')(function* () {
    const capture = recording
    if (!capture) return {}
    recording = undefined
    const entry = yield* capture.writer.finish.pipe(Effect.ensuring(close(capture.scope)))
    return appendEntry(store.value, entry)
  })
  const finalize = Effect.gen(function* () {
    if (recording) yield* store.commit('capture.closed', yield* finish())
  })
  const clear = Effect.gen(function* () {
    received = initial
    preRoll.clear()
    yield* mailbox.reset
  })
  const release = Effect.gen(function* () {
    const old = active
    active = undefined
    ++epoch
    yield* finalize.pipe(Effect.ensuring(old ? close(old.scope) : Effect.void), Effect.ensuring(clear))
  })

  const start = Effect.fn('Station.acquire')(function* (cfg: Config, raw = false) {
    const scope = yield* Scope.fork(owner)
    const token = { epoch: ++epoch }
    let failed = false
    const lost = (message: string) => {
      if (failed) return
      failed = true
      mailbox.offerUnsafe({ kind: 'loss', epoch: token.epoch, message })
    }
    const receive = (sample: Sample) => {
      if (failed) return
      if (!mailbox.offerUnsafe({ kind: 'sample', epoch: token.epoch, sample }))
        lost('Receiver backlog exceeded, capture interrupted')
    }
    const device = devices.find((d) => 'rtl:' + d.index === cfg.source)
    const link = yield* radio.open(exe, cfg, store.value.inputs, device, raw, receive, lost).pipe(
      Scope.provide(scope),
      Effect.onError(() => close(scope))
    )
    active = { scope, link, raw, token }
    return link.config
  })
  const change = Effect.fn('Station.tune')(function* (to: Config, raw = false) {
    const before = store.value.config,
      restore = !!active
    error = null
    const replace = Effect.gen(function* () {
      if (active?.link.retune && !active.raw && !recording && !raw && sameExceptHz(before, to)) {
        yield* active.link.retune(to.hz)
        active.token.epoch = ++epoch
        yield* clear
        return to
      }
      yield* release
      return yield* start(to, raw)
    })
    return yield* replace.pipe(
      Effect.catch((problem) =>
        Effect.gen(function* () {
          yield* release
          let message = problem.message
          if (restore) {
            const outcome = yield* start(before).pipe(
              Effect.match({
                onSuccess: () => ' Previous receiver restored.',
                onFailure: (e) => ' Restore failed: ' + e.message
              })
            )
            message += outcome
          }
          yield* warn(message)
          yield* store.commit('receiver.fault', {})
          yield* notify
          return yield* failure(problem.area, message)
        })
      )
    )
  })

  const loss = Effect.fn('Station.lost')(function* (message: string) {
    yield* release
    const normal = message === 'Replay complete'
    if (normal) error = null
    else yield* warn(message)
    yield* store.commit(normal ? 'replay.ended' : 'input.lost', {})
    yield* notify
  })
  const ingest = Effect.fnUntraced(function* (incoming: Sample) {
    const sample = presentSample(store.value, incoming)
    received = observe(received, store.value.config, sample, yield* Clock.currentTimeMillis)
    if (sample.type === 'audio') preRoll.write(sample.pcm)
    if (sample.type === 'audio' || sample.type === 'spectrum') yield* publish(sample)
    if (
      recording &&
      (sample.type === 'audio' || sample.type === 'iq') &&
      sample.type === recording.writer.info.kind
    ) {
      yield* recording.writer
        .write(sample.type === 'iq' ? sample.data : sample.pcm)
        .pipe(
          Effect.catch((e) =>
            sample.type === 'iq'
              ? loss(e.message)
              : warn(e.message).pipe(Effect.andThen(finalize), Effect.andThen(notify))
          )
        )
    }
  })

  const executeCommand = Effect.fn('Station.execute')(function* (cmd: Command, key: string) {
    if (cmd.op === 'status') return yield* snapshot
    if (cmd.op === 'events') return yield* store.events(cmd.after)
    const payload = JSON.stringify(cmd)
    const receipt = yield* store.receipt(key)
    if (receipt) {
      if (receipt.body !== payload) return yield* invalid('Command id reused with different input')
      return { ...(yield* snapshot), receipt: receipt.revision }
    }
    const commit = Effect.fnUntraced(function* (patch: Change, kind: string = cmd.op) {
      yield* store.commit(kind, patch, key, payload)
      const state = yield* snapshot
      yield* publish({ type: 'status', state })
      return state
    })
    switch (cmd.op) {
      case 'sources':
        available = yield* availability(store.value.inputs)
        if (!active?.link.config.source.startsWith('rtl:')) devices = yield* radio.scan(exe)
        return yield* commit({}, 'sources.scanned')
      case 'plan': {
        const decision = plan(yield* snapshot, cmd.config, randomUUID())
        if (decision._tag === 'Rejected') return yield* invalid(decision.reason)
        if (plans.size >= 128) plans.delete(plans.keys().next().value!)
        plans.set(decision.plan.id, decision.plan)
        return decision.plan
      }
      case 'apply': {
        const p = plans.get(cmd.id)
        if (
          !p ||
          p.revision !== store.revision ||
          (cmd.revision !== undefined && cmd.revision !== p.revision)
        )
          return yield* invalid('Unknown or stale plan. Re-plan against current station state.')
        plans.delete(p.id)
        yield* store.commit('receiver.requested', {})
        const next = yield* change(p.config)
        return yield* commit(transition(store.value, next), 'receiver.tuned').pipe(
          Effect.onError(() => release.pipe(Effect.catch((e) => warn(e.message))))
        )
      }
      case 'shutdown':
      case 'stop': {
        yield* release
        error = null
        const reply = yield* commit({})
        if (cmd.op === 'shutdown') yield* mailbox.close
        return reply
      }
      case 'inputs': {
        const { op, ...updates } = cmd
        const old = store.value.inputs,
          next = { ...old, ...updates }
        if (next.tcp) yield* attempt('command', () => tcpAddress(next.tcp))
        if (next.sbs) yield* attempt('command', () => tcpAddress(next.sbs))
        if (next.file && (old.file !== next.file || old.fileHz !== next.fileHz)) {
          const valid =
            isAbsolute(next.file) &&
            (yield* fs.stat(next.file).pipe(Effect.mapError(fault('storage')))).type === 'File'
          if (!valid) return yield* invalid('Select a local I/Q capture file')
          next.fileHz = (yield* sigmfCenter(next.file)) ?? next.fileHz
        }
        const source = active?.link.config.source
        if (
          (source === 'file' && (old.file !== next.file || old.fileHz !== next.fileHz)) ||
          (source === 'tcp' && old.tcp !== next.tcp) ||
          (source === 'soapy' && old.soapy !== next.soapy)
        )
          return yield* invalid('Stop this receiver before reconfiguring its input.')
        if (old.sbs !== next.sbs) yield* setFeed(next.sbs)
        const previous = available
        if (old.file !== next.file) available = yield* availability(next)
        return yield* commit({ inputs: next }).pipe(
          Effect.tapError(() => {
            available = previous
            return old.sbs !== next.sbs ? setFeed(old.sbs) : Effect.void
          })
        )
      }
      case 'center':
        if (Math.abs(cmd.lat) > 85 || Math.abs(cmd.lon) > 180)
          return yield* invalid('Invalid map center')
        return yield* commit({ center: { lat: cmd.lat, lon: cmd.lon } })
      case 'bank':
        if (cmd.revision !== undefined && cmd.revision !== store.revision)
          return yield* invalid('Stale memory set. Preview again.')
        return yield* commit({ bank: cmd.bank })
      case 'pin': {
        const { op, ...data } = cmd
        const entry = {
          ...data,
          id: randomUUID(),
          kind: data.mode === 'ADSB' ? 'Track' : 'Marker',
          time: utc(yield* Clock.currentTimeMillis)
        }
        return yield* commit(appendEntry(store.value, entry))
      }
      case 'clip': {
        const samples = preRoll.snapshot()
        if (!active || !samples.length) return yield* invalid('No received audio in the buffer')
        return yield* Effect.scoped(
          Effect.gen(function* () {
            const writer = yield* openCapture(
              dir,
              store.value.config,
              'audio',
              yield* Clock.currentTimeMillis
            )
            yield* writer.write(samples)
            return yield* commit(appendEntry(store.value, yield* writer.finish))
          })
        )
      }
      case 'record': {
        const cfg = store.value.config
        if (cmd.kind === 'stop') {
          if (!recording) return yield* invalid('No active recording')
          const raw = recording.writer.info.kind === 'iq'
          const result = yield* finish().pipe(
            Effect.flatMap((patch) => commit(patch, 'capture.closed')),
            Effect.tapError(() => (raw ? release : Effect.void))
          )
          if (!raw || !active) return result
          yield* change(cfg)
          yield* notify
          return yield* snapshot
        }
        if (!active) return yield* invalid('Start a receiver before recording')
        if (recording) return yield* invalid('Already recording')
        if (cmd.kind === 'audio' && cfg.job !== 'listen')
          return yield* invalid('This job has no demodulated audio')
        if (cmd.kind === 'iq') {
          if (cfg.source === 'file' || cfg.source === 'demo')
            return yield* invalid('Raw I/Q recording requires a live receiver')
          yield* change(cfg, true)
        }
        const scope = yield* Scope.fork(owner)
        const writer = yield* openCapture(
          dir,
          cfg,
          cmd.kind,
          yield* Clock.currentTimeMillis,
          cfg.source === 'file' ? store.value.inputs.fileHz : cfg.hz
        ).pipe(
          Scope.provide(scope),
          Effect.onError(() => close(scope)),
          Effect.tapError(() => (cmd.kind === 'iq' ? change(cfg) : Effect.void))
        )
        recording = { scope, writer }
        return yield* commit({}, 'capture.started').pipe(
          Effect.tapError(() =>
            Effect.gen(function* () {
              yield* finish()
              if (cmd.kind === 'iq') yield* change(cfg)
            })
          )
        )
      }
    }
  })

  const dispatch = Effect.fnUntraced(function* (event: Notice) {
    switch (event.kind) {
      case 'flight':
        if (event.epoch === feedEpoch)
          external = updateTrack(
            external,
            { ...event.report, origin: 'sbs', seen: yield* Clock.currentTimeMillis },
            'hex'
          )
        return
      case 'feed':
        if (event.epoch === feedEpoch) feed = event.state
        return
      case 'sample':
        if (active && event.epoch === epoch) yield* ingest(event.sample)
        return
      case 'loss':
        if (active && event.epoch === epoch) yield* loss(event.message)
    }
  })
  yield* Effect.addFinalizer(() => release.pipe(Effect.catch((e) => Effect.logError(e))))
  yield* mailbox.run({ command: executeCommand, notice: dispatch, warn })
  const { execute } = mailbox
  const status = execute({ op: 'status' })
  return {
    execute,
    status,
    events: Stream.fromPubSub(events),
    broadcast: status.pipe(
      Effect.flatMap((state) => publish({ type: 'status', state })),
      Effect.ignore
    ),
    drop: mailbox.drop,
    shutdown: mailbox.shutdown
  }
})
export class Station extends Context.Service<Station, Effect.Success<ReturnType<typeof makeStation>>>()(
  'bandshift/Station'
) {}
export const stationLayer = (options: Options, drivers: Layer.Layer<Radio> = radioLayer) =>
  Layer.effect(Station, makeStation(options)).pipe(
    Layer.provide(Layer.merge(storeLayer(options.dir), drivers)),
    Layer.provide(NodeFileSystem.layer)
  )
