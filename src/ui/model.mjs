export const pages = ['Receiver', 'Flights', 'Signal hunt', 'Lab', 'Logbook']
export const modes = ['WFM', 'NFM', 'AM', 'USB', 'LSB', 'CW']
export const jobs = { listen: 'Receiver', adsb: 'ADS-B', hunt: 'Signal hunt' }
export const pageFor = (job) => ({ listen: 0, adsb: 1, hunt: 2 })[job]
export const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, value))
export const fmt = (hz, digits = 3) => (hz / 1e6).toFixed(digits)
export const mhz = (hz) => String(+fmt(hz, 6))
export const hzUnit = (hz) =>
  hz >= 1e6 ? mhz(hz) + ' MHz' : hz >= 1e3 ? +(hz / 1000).toFixed(3) + ' kHz' : hz + ' Hz'
export const pad = (n) => String(n).padStart(2, '0')
export const duration = (t) => pad(Math.floor(t / 60)) + ':' + pad(Math.floor(t % 60))
export const comma = (n) => (Number.isFinite(n) ? n.toLocaleString('en-US') : '—')
export const display = (n) => (Number.isFinite(n) ? +n.toFixed(1) : '—')
export const selected = (s) => s.bank.find((p) => p.hz === s.config.hz && p.mode === s.config.mode)
export const source = (s) => s.sources.find((p) => p.id === s.config.source)
export const modelName = (d) =>
  d?.id === 'soapy' ? 'Configured device' : (d?.model ?? 'Choose a receiver')
export const span = (s, view) => (source(s)?.rate ?? 0) / 2 ** view.zoom
export const spectrumKey = (s) =>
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
export const listening = (hz, mode) => ({ hz, mode, job: 'listen' })
export const task = (job) =>
  job === 'adsb' ? { job, mode: 'ADSB', hz: 1090000000 } : { job, mode: 'IQ', hz: 433920000 }

export const initialView = {
  page: 0,
  experiment: 0,
  flight: null,
  burst: null,
  entry: null,
  zoom: 0,
  peak: false,
  frozen: false,
  full: false,
  mapZoom: 1,
  rings: true,
  threshold: 15
}

// Only the station owns frequency, jobs, memories and capture state.
export function update(view, action, value) {
  switch (action) {
    case 'page':
      return { ...view, page: Number(value), full: false }
    case 'experiment':
      return { ...view, experiment: Number(value) }
    case 'toggle':
      return ['full', 'rings', 'peak', 'frozen'].includes(value)
        ? { ...view, [value]: !view[value] }
        : view
    case 'zoom':
      return { ...view, zoom: clamp(view.zoom + Number(value), 0, 5) }
    case 'mapZoom':
      return { ...view, mapZoom: clamp(view.mapZoom * Number(value), 0.125, 4) }
    case 'flight':
    case 'entry':
      return { ...view, [action]: value }
    case 'threshold':
    case 'burst':
      return { ...view, [action]: Number(value) }
    default:
      return view
  }
}
