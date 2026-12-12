import type { Burst, Config, Mode, Source, State } from '../domain.ts'

export const isPage = (page: number): page is Page =>
  Number.isInteger(page) && page >= 0 && page < pages.length
export type Page = 0 | 1 | 2 | 3 | 4
export type View = Readonly<{
  page: Page
  experiment: number
  instrument: boolean
  flight: string | null
  burst: number | null
  entry: string | null
  zoom: number
  peak: boolean
  frozen: boolean
  full: boolean
  mapZoom: number
  previousMapZoom: number
  rings: boolean
  threshold: number
}>
export const toggles = ['full', 'rings', 'peak', 'frozen'] as const
export type ViewMessage =
  | { type: 'mapRange' }
  | { type: 'page'; value: Page }
  | { type: 'toggle'; value: (typeof toggles)[number] }
  | { type: 'flight' | 'entry'; value: string }
  | { type: 'experiment' | 'zoom' | 'mapZoom' | 'threshold' | 'burst'; value: number }
export const pages = ['Receiver', 'Flights', 'Signal hunt', 'Lab', 'Logbook']
export const modes = ['WFM', 'NFM', 'AM', 'USB', 'LSB', 'CW'] as const
export const jobs = { listen: 'Receiver', adsb: 'ADS-B', hunt: 'Signal hunt' }
export const pageFor = (job: Config['job']): Page => (({ listen: 0, adsb: 1, hunt: 2 }) as const)[job]
export const clamp = (value: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, value))
export const fmt = (hz: number, digits = 3) => (hz / 1e6).toFixed(digits)
export const mhz = (hz: number) => String(+fmt(hz, 6))
export const hzUnit = (hz: number) =>
  hz >= 1e6 ? mhz(hz) + ' MHz' : hz >= 1e3 ? +(hz / 1000).toFixed(3) + ' kHz' : hz + ' Hz'
export const pad = (n: number) => String(n).padStart(2, '0')
export const duration = (t: number) => pad(Math.floor(t / 60)) + ':' + pad(Math.floor(t % 60))
export const comma = (n: number | undefined) =>
  n !== undefined && Number.isFinite(n) ? n.toLocaleString('en-US') : '—'
export const display = (n: number | undefined) =>
  n !== undefined && Number.isFinite(n) ? +n.toFixed(1) : '—'
export const selected = (s: State) =>
  s.bank.find((p) => p.hz === s.config.hz && p.mode === s.config.mode)
export const source = (s: State) => s.sources.find((p) => p.id === s.config.source)
export const modelName = (d: Source | undefined) =>
  d?.id === 'soapy' ? 'Configured device' : (d?.model ?? 'Choose a receiver')
export const span = (s: State, view: Pick<View, 'zoom'>) => (source(s)?.rate ?? 0) / 2 ** view.zoom
export const spectrumKey = (s: State) =>
  JSON.stringify([
    s.running,
    s.config.source,
    s.config.hz,
    s.config.job,
    s.config.mode,
    s.config.bw,
    s.config.direct,
    s.config.gain,
    s.recording?.kind === 'iq'
  ])
export const listening = (hz: number, mode: Mode): Partial<Config> => ({ hz, mode, job: 'listen' })
export const task = (job: 'adsb' | 'hunt'): Partial<Config> =>
  job === 'adsb' ? { job, mode: 'ADSB', hz: 1090000000 } : { job, mode: 'IQ', hz: 433920000 }

export const regionalZoom = 0.125
export const rangeTitle = (zoom: number) =>
  zoom === regionalZoom ? 'Return to previous zoom' : 'Fit a 200 NM radius around the map center'

export const initialView: View = {
  page: 0,
  experiment: 0,
  instrument: false,
  flight: null,
  burst: null,
  entry: null,
  zoom: 0,
  peak: false,
  frozen: false,
  full: false,
  mapZoom: 1,
  previousMapZoom: 1,
  rings: true,
  threshold: 15
}

// Only the station owns frequency, jobs, memories and capture state.
export function update(view: View, msg: ViewMessage): View {
  switch (msg.type) {
    case 'page':
      return { ...view, page: msg.value, full: false }
    case 'experiment':
      return { ...view, experiment: msg.value, instrument: false }
    case 'toggle':
      return { ...view, [msg.value]: !view[msg.value] }
    case 'zoom':
      return { ...view, zoom: clamp(view.zoom + msg.value, 0, 5) }
    case 'mapRange':
      return view.mapZoom === regionalZoom
        ? { ...view, mapZoom: view.previousMapZoom }
        : { ...view, previousMapZoom: view.mapZoom, mapZoom: regionalZoom }
    case 'mapZoom': {
      const mapZoom = clamp(view.mapZoom * msg.value, regionalZoom, 4)
      return mapZoom === regionalZoom && view.mapZoom > regionalZoom
        ? { ...view, previousMapZoom: view.mapZoom, mapZoom }
        : { ...view, mapZoom }
    }
    case 'flight':
    case 'entry':
    case 'threshold':
    case 'burst':
      return { ...view, [msg.type]: msg.value }
  }
}

export const activeFlight = (s: State, v: View) =>
  s.flights.find((f) => f.hex === v.flight) ?? s.flights[0]
export const activeEntry = (s: State, v: View) =>
  s.journal.find((e) => e.id === v.entry) ?? s.journal[0]
export function detections(s: Pick<State, 'bursts'>, v: View, now: number) {
  const seen = new Map<number, [Burst, ...Burst[]]>()
  for (const b of s.bursts) {
    if (b.snr < v.threshold || b.at < now - 90000) continue
    const events = seen.get(b.hz)
    if (events) events.push(b)
    else seen.set(b.hz, [b])
  }
  const all = [...seen.values()].map((events) => ({ ...events[0], events })).sort((a, b) => a.hz - b.hz)
  const selected = all.find((b) => b.hz === v.burst) ?? all[0]
  return { all, selected }
}
