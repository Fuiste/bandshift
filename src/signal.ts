import { rate } from './domain.ts'
import type { Burst, Config, Flight } from './domain.ts'

export type Vessel = Readonly<{
  mmsi: string
  name?: string
  lat?: number
  lon?: number
  speed?: number
  track?: number
  heading?: number
  seen: number
}>
export type Sensor = Readonly<{
  id: string
  protocol: string
  celsius: number
  humidity?: number
  seen: number
}>
export type Sample =
  | { type: 'audio'; pcm: Buffer }
  | { type: 'iq'; data: Buffer }
  | { type: 'spectrum'; bins: Buffer; peak: number }
  | ({ type: 'adsb' } & Omit<Flight, 'seen'>)
  | ({ type: 'sensor' } & Omit<Sensor, 'seen'>)
  | ({ type: 'ais' } & Omit<Vessel, 'seen'>)
export const decibels = (n: number) => n * (128 / 255) - 128
type Candidate = { hz: number; snr: number }
export function peaks(bins: Uint8Array, center: number, span: number): Candidate[] {
  const n = bins.length,
    scale = rate / n,
    half = Math.floor(Math.min(rate, span) / scale / 2)
  const low = Math.max(0, n / 2 - half),
    hi = Math.min(n, n / 2 + half)
  const floor = Uint8Array.from(bins.subarray(low, hi)).sort()[half] ?? 0
  const hits: Candidate[] = []
  for (let i = low; i < hi; i++) {
    const p = bins[i]!
    if (p - floor < 22 || Math.abs(i - n / 2) < 1 || p < (bins[i - 1] ?? 0) || p <= (bins[i + 1] ?? 0))
      continue
    const hz = Math.round(center + (i - n / 2) * scale),
      snr = Math.round(((p - floor) * 128) / 255)
    const last = hits.at(-1)
    if (last && hz - last.hz < 12500) {
      if (snr > last.snr) hits[hits.length - 1] = { hz, snr }
    } else hits.push({ hz, snr })
  }
  return hits.sort((a, b) => b.snr - a.snr).slice(0, 24)
}
const tenth = (x: number) => Math.round(x / 100) / 10
export function detect(previous: readonly Burst[], current: readonly Candidate[], at: number): Burst[] {
  const next = previous.filter((b) => at - b.at < 90000)
  for (const { hz, snr } of current) {
    const idx = next.findIndex((b) => Math.abs(hz - b.hz) < 10000)
    const before = next[idx]
    if (before && at - (before.at + before.width * 1000) < 240) {
      next[idx] = {
        ...before,
        snr: Math.max(snr, before.snr),
        width: Math.max(0.05, tenth(at - before.at))
      }
    } else
      next.unshift({
        hz: before?.hz ?? hz,
        snr,
        at,
        width: 0.05,
        period: before ? tenth(at - before.at) : 0
      })
  }
  return next.slice(0, 1024)
}
export function updateTrack<T extends { seen: number }>(
  xs: readonly T[],
  incoming: T,
  key: keyof T
): readonly T[] {
  const prev = xs.find((f) => f[key] === incoming[key])
  return [{ ...prev, ...incoming }, ...xs.filter((f) => f[key] !== incoming[key])].slice(0, 512)
}

/** Prefer positioned reports, breaking ties by freshness. Keep source attribution intact. */
export function mergeFlights(
  local: readonly Flight[],
  remote: readonly Flight[],
  now: number
): Flight[] {
  const positioned = (f: Flight) => Number(f.lat != null && f.lon != null)
  const best = new Map<string, Flight>()
  for (const f of [...local, ...remote]) {
    if (now - f.seen >= 120000) continue
    const prev = best.get(f.hex)
    if (
      !prev ||
      positioned(f) > positioned(prev) ||
      (positioned(f) === positioned(prev) && f.seen > prev.seen)
    )
      best.set(f.hex, f)
  }
  return Array.from(best.values()).sort((a, b) => b.seen - a.seen)
}

// An explicit bench source exercises the same downstream transport and storage as a radio.
const aircraft = [
  ['ASA428', 47.687, -122.19, 155, 12400, 296, -840],
  ['DAL182', 47.391, -122.54, 32, 6600, 227, -580],
  ['SKW3721', 47.815, -122.66, 212, 18100, 351, 1230],
  ['UAL721', 47.35, -122.05, 270, 24100, 418, 970],
  ['N821RP', 47.618, -122.83, 87, 3500, 130, 0],
  ['SWA352', 47.827, -122.324, 187, 9200, 260, -670],
  ['ASA905', 47.526, -122.37, 351, 2400, 169, 950],
  ['QXE2231', 47.515, -122.024, 74, 14800, 319, 910]
] as const
const demoBands = [
  [-998000, 27000, 22],
  [-800000, 54000, 42],
  [-634000, 3800, 24],
  [-413000, 38000, 19],
  [-234000, 5800, 28],
  [0, 59000, 51],
  [169000, 5500, 26],
  [398000, 47000, 36],
  [604000, 3300, 19],
  [800000, 56000, 45],
  [1060000, 6800, 24]
] as const
const pulseBands = [
  [-283000, 4200, 27],
  [-112000, 3200, 30],
  [3800, 4500, 43],
  [195000, 4600, 33],
  [332000, 4200, 17]
] as const
export function bench(c: Config, deliver: (s: Sample) => void) {
  let tick = 0
  const bands = c.job === 'hunt' ? pulseBands : demoBands
  const profiles = bands.map(([f, w, p]) =>
    Float32Array.from({ length: 2048 }, (_, i) => {
      const distance = (((i - 1024) * rate) / 2048 - f) / w
      return Math.exp(-Math.pow(distance, 4)) * (0.91 + 0.09 * Math.cos(distance * 10)) * p
    })
  )
  const timer = setInterval(() => {
    if (c.job === 'listen') {
      const pcm = Buffer.alloc(1920)
      for (let i = 0; i < 960; i++) {
        const t = (tick * 960 + i) / 48000
        pcm.writeInt16LE(
          Math.round(940 * Math.sin(t * 2 * Math.PI * 440) * (1 + Math.sin(t * 1.9)) * 0.5),
          2 * i
        )
      }
      deliver({ type: 'audio', pcm })
    }
    if (c.job === 'adsb' && tick % 50 === 0)
      aircraft.forEach(([callsign, lat, lon, track, alt, speed, roc], i) => {
        const t = (tick / 50) % 90
        deliver({
          type: 'adsb',
          hex: 'D0000' + i,
          callsign,
          lat: lat + (t * speed * Math.cos((track * Math.PI) / 180)) / 216000,
          lon: lon + (t * speed * Math.sin((track * Math.PI) / 180)) / 145000,
          track,
          alt,
          speed,
          roc
        })
      })
    if (tick % 3 === 0) {
      const bins = Buffer.alloc(2048)
      for (let i = 0; i < 2048; i++) {
        let signal = 0
        for (let k = 0; k < profiles.length; k++) {
          if (c.job === 'hunt' && (tick + 27 * k) % (120 + 53 * k) > 27 + k * 5) continue
          signal += profiles[k]![i]!
        }
        bins[i] = Math.round(
          ((39 + signal * (0.83 + 0.28 * Math.random()) + 9 * Math.random()) * 255) / 128
        )
      }
      deliver({ type: 'spectrum', bins, peak: decibels(Math.max(...bins)) })
    }
    tick++
  }, 20)
  return () => clearInterval(timer)
}
