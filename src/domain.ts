import { Schema as S } from 'effect'

export const rate = 2400000
export const audioRate = 48000
export const bandwidths = {
  WFM: 150000,
  NFM: 12500,
  AM: 9000,
  USB: 2700,
  LSB: 2700,
  CW: 500,
  ADSB: 2000000,
  IQ: 800000
} as const
export const modes = ['WFM', 'NFM', 'AM', 'USB', 'LSB', 'CW', 'ADSB', 'IQ'] as const
export type Mode = (typeof modes)[number]
const mode = S.Literals(modes)
const bounded = (lo: number, hi: number) =>
  S.Int.check(S.isGreaterThanOrEqualTo(lo), S.isLessThanOrEqualTo(hi))
const hz = bounded(1, 4_200_000_000)
const label = S.NonEmptyString.check(S.isMaxLength(128), S.isPattern(/^[^\u0000-\u001f]+$/u))
const source = S.String.check(S.isPattern(/^(?:rtl:\d{1,3}|demo|file|tcp|soapy)$/))
const gain = S.NullOr(S.Finite.check(S.isGreaterThanOrEqualTo(0), S.isLessThanOrEqualTo(100)))
const job = S.Literals(['listen', 'adsb', 'hunt'])
const fields = {
  source,
  hz,
  mode,
  job,
  bw: bounded(100, rate),
  step: bounded(1, 10_000_000),
  gain,
  squelch: bounded(-128, 0),
  direct: S.Boolean
}
const config = S.Struct(fields)
const patch = S.Struct({
  source: S.optional(source),
  hz: S.optional(hz),
  mode: S.optional(mode),
  job: S.optional(job),
  bw: S.optional(fields.bw),
  step: S.optional(fields.step),
  gain: S.optional(gain),
  squelch: S.optional(fields.squelch),
  direct: S.optional(S.Boolean)
})
export type Config = typeof config.Type
const memory = S.Struct({ name: label, hz, mode })
export type Memory = typeof memory.Type
const inputFields = {
  tcp: S.String.check(S.isMaxLength(255)),
  sbs: S.String.check(S.isMaxLength(255)),
  soapy: S.String.check(S.isMaxLength(512)),
  file: S.String.check(S.isMaxLength(2048)),
  fileHz: hz
}
const inputs = S.Struct(inputFields)
export type Inputs = typeof inputs.Type
export const Command = S.Union([
  S.Struct({ op: S.Literals(['status', 'sources', 'stop', 'clip', 'shutdown']) }),
  S.Struct({ op: S.Literal('events'), after: bounded(0, Number.MAX_SAFE_INTEGER) }),
  S.Struct({ op: S.Literal('plan'), config: patch }),
  S.Struct({ op: S.Literal('apply'), id: label, revision: S.optional(S.Int) }),
  S.Struct({ op: S.Literal('record'), kind: S.Literals(['audio', 'iq', 'stop']) }),
  S.Struct({ op: S.Literal('pin'), name: label, hz, mode, detail: S.String.check(S.isMaxLength(512)) }),
  S.Struct({
    op: S.Literal('bank'),
    revision: S.optional(S.Int),
    bank: S.Array(memory).check(S.isMaxLength(512))
  }),
  S.Struct({ op: S.Literal('center'), lat: S.Finite, lon: S.Finite }),
  S.Struct({
    op: S.Literal('inputs'),
    tcp: S.optional(inputFields.tcp),
    sbs: S.optional(inputFields.sbs),
    soapy: S.optional(inputFields.soapy),
    file: S.optional(inputFields.file),
    fileHz: S.optional(hz)
  })
])
export type Command = typeof Command.Type
export const parseCommand = S.decodeUnknownSync(Command, { onExcessProperty: 'error' })
export type Source = Readonly<{
  id: string
  name: string
  model: string
  type: string
  driver: string
  min: number
  max: number
  rate: number
  available: boolean
  hf: boolean
}>
export type Recording = Readonly<{ kind: 'audio' | 'iq'; started: number }>
export type Entry = Memory &
  Readonly<{ id: string; kind: string; time: string; detail: string; file?: string }>
export type Flight = Readonly<{
  origin?: 'sbs' | 'local'
  hex: string
  callsign?: string
  lat?: number
  lon?: number
  alt?: number
  speed?: number
  track?: number
  roc?: number
  seen: number
}>
export type Burst = Readonly<{ hz: number; snr: number; width: number; period: number; at: number }>
export const defaultConfig: Config = {
  source: 'demo',
  hz: 94900000,
  mode: 'WFM',
  job: 'listen',
  bw: 150000,
  step: 100000,
  gain: 14.4,
  squelch: -110,
  direct: false
}
export const initialBank: readonly Memory[] = [
  { name: 'KUOW-FM', hz: 94900000, mode: 'WFM' },
  { name: 'KEXP', hz: 90300000, mode: 'WFM' },
  { name: 'Classical KING', hz: 98100000, mode: 'WFM' },
  { name: 'Weather radio', hz: 162550000, mode: 'NFM' },
  { name: 'AM broadcast', hz: 1000000, mode: 'AM' },
  { name: 'Shortwave · 31 m', hz: 9580000, mode: 'AM' },
  { name: '20 m band', hz: 14230000, mode: 'USB' },
  { name: 'Time signal', hz: 10000000, mode: 'AM' }
]
export type Persistent = Readonly<{
  config: Config
  previous: Config | null
  inputs: Inputs
  center: { lat: number; lon: number }
  bank: readonly Memory[]
  journal: readonly Entry[]
}>
export const defaults: Persistent = {
  config: defaultConfig,
  previous: null,
  inputs: { sbs: '', tcp: '127.0.0.1:1234', soapy: '', file: '', fileHz: 94900000 },
  center: { lat: 47.57, lon: -122.38 },
  bank: initialBank,
  journal: []
}
export type State = Persistent &
  Readonly<{
    revision: number
    running: boolean
    device: string | null
    recording: Recording | null
    sources: readonly Source[]
    error: string | null
    flights: readonly Flight[]
    bursts: readonly Burst[]
    drops: number
    frames: number
  }>
export type Plan = Readonly<{
  id: string
  revision: number
  config: Config
  impacts: readonly string[]
}>
export type Decision =
  | { readonly _tag: 'Rejected'; readonly reason: string }
  | { readonly _tag: 'Ready' | 'Consent'; readonly plan: Plan }
export const reject = (reason: string): Decision => ({ _tag: 'Rejected', reason })

// For each passband [lo,hi], every center in [hi-u,lo+u] covers it.
export const admissible = (
  ranges: readonly (readonly [number, number])[],
  u: number,
  limits: readonly [number, number]
) =>
  ranges.reduce<readonly [number, number]>(
    ([l, r], [a, b]) => [Math.max(l, b - u), Math.min(r, a + u)],
    limits
  )
export const fits = (
  ranges: readonly (readonly [number, number])[],
  u: number,
  limits: readonly [number, number]
) => {
  const [l, r] = admissible(ranges, u, limits)
  return l <= r && ranges.every(([a, b]) => a <= b)
}
export type Patch = typeof patch.Type
export function plan(s: State, p: Patch, id: string): Decision {
  const c = s.config,
    sid = p.source ?? c.source
  const src = s.sources.find((x) => x.id === sid)
  if (!src?.available)
    return reject('Input unavailable. Check the driver or source settings and rescan.')
  const task =
    p.job ?? (p.mode === 'ADSB' ? 'adsb' : p.mode === 'IQ' ? 'hunt' : p.mode ? 'listen' : c.job)
  const m =
    task === 'adsb'
      ? 'ADSB'
      : task === 'hunt'
        ? 'IQ'
        : (p.mode ?? (c.job === 'listen' ? c.mode : 'WFM'))
  if (task === 'listen' && (m === 'ADSB' || m === 'IQ')) return reject('Choose a listening mode.')
  const target =
    task === 'adsb' ? 1090000000 : (p.hz ?? (task === 'hunt' && c.job !== 'hunt' ? 433920000 : c.hz))
  const bandwidth = task === 'adsb' ? bandwidths.ADSB : (p.bw ?? (m === c.mode ? c.bw : bandwidths[m]))
  if (target < src.min || target > src.max)
    return reject('Frequency outside input range (' + src.min + '–' + src.max + ' Hz).')
  const [minBw, maxBw] = (
    {
      WFM: [50000, 200000],
      NFM: [4000, 32000],
      AM: [2000, 32000],
      USB: [500, 12000],
      LSB: [500, 12000],
      CW: [100, 4000],
      ADSB: [2000000, 2000000],
      IQ: [100, rate]
    } as const
  )[m]
  if (bandwidth < minBw || bandwidth > maxBw)
    return reject('Filter must be ' + minBw + '–' + maxBw + ' Hz for ' + m + '.')
  if (sid === 'file' && Math.abs(target - s.inputs.fileHz) > (m === 'ADSB' ? 0 : 1100000))
    return reject('Invalid I/Q center offset.')
  if (
    sid === 'file' &&
    !fits([[target - bandwidth / 2, target + bandwidth / 2]], rate / 2, [
      s.inputs.fileHz,
      s.inputs.fileHz
    ])
  )
    return reject('Passband falls outside recorded I/Q.')
  const direct =
    sid.startsWith('rtl:') &&
    (p.direct ?? (target === c.hz && sid === c.source ? c.direct : target < 25000000))
  if (sid.startsWith('rtl:') && ((direct && target > 28800000) || (!direct && target < 24000000)))
    return reject('Use direct Q below 24 MHz and tuner above 28.8 MHz.')
  const cfg: Config = {
    ...c,
    ...p,
    source: sid,
    mode: m,
    hz: target,
    job: task,
    bw: bandwidth,
    direct,
    gain:
      p.gain !== undefined
        ? p.gain
        : task === 'adsb' && c.job !== 'adsb'
          ? 49.6
          : c.job === 'adsb' && task !== 'adsb'
            ? s.previous
              ? s.previous.gain
              : 14.4
            : c.gain,
    step:
      p.step ??
      (m === c.mode ? c.step : m === 'WFM' ? 100000 : m === 'NFM' ? 12500 : m === 'AM' ? 5000 : 100)
  }
  const impacts = s.running
    ? [
        c.source !== cfg.source ? 'Release the current source.' : null,
        c.job !== task
          ? 'Stop ' +
            { listen: 'listening', adsb: 'ADS-B decoding', hunt: 'signal hunting' }[c.job] +
            '.'
          : null,
        c.direct !== direct
          ? 'Switch to ' +
            (direct ? 'direct Q sampling. An HF antenna may be needed.' : 'the tuner input.')
          : null,
        s.recording ? 'Finish and save the current recording.' : null
      ].filter((x): x is string => x !== null)
    : []
  return {
    _tag: impacts.length ? 'Consent' : 'Ready',
    plan: { id, revision: s.revision, config: cfg, impacts }
  }
}
export type Change = Partial<Persistent>
export const evolve = (state: Persistent, change: Change): Persistent => ({ ...state, ...change })
export const transition = (s: Persistent, c: Config): Change => ({
  config: c,
  previous: c.job === 'listen' ? null : s.config.job === 'listen' ? s.config : s.previous
})
export const appendEntry = (s: Persistent, entry: Entry): Change => ({
  journal: [entry, ...s.journal].slice(0, 500)
})
