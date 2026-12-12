import type { Snapshot } from './contract.ts'
import { rate, type Config, type Persistent } from './domain.ts'
import { detect, peaks, updateTrack, type Sample } from './signal.ts'

export type Observations = Pick<Snapshot, 'frames' | 'bursts' | 'flights' | 'sensors' | 'vessels'>
export const initial: Observations = { frames: 0, bursts: [], flights: [], sensors: [], vessels: [] }

// An offset file tune moves the spectrum's origin. Exclude out-of-window
// power when calculating the peak shown beside those bins.
export function presentSample(state: Persistent, sample: Sample): Sample {
  const { config, inputs } = state
  if (sample.type !== 'spectrum' || config.source !== 'file' || config.hz === inputs.fileHz)
    return sample
  const delta = Math.round(((config.hz - inputs.fileHz) * sample.bins.length) / rate)
  const bins = Buffer.alloc(sample.bins.length)
  sample.bins.copy(bins, Math.max(0, -delta), Math.max(0, delta))
  return { ...sample, bins, peak: (Math.max(...bins) * 128) / 255 - 128 }
}

export function observe(state: Observations, cfg: Config, sample: Sample, now: number): Observations {
  switch (sample.type) {
    case 'adsb':
      return {
        ...state,
        flights: updateTrack(state.flights, { ...sample, origin: 'local', seen: now }, 'hex')
      }
    case 'ais':
      return { ...state, vessels: updateTrack(state.vessels, { ...sample, seen: now }, 'mmsi') }
    case 'sensor':
      return { ...state, sensors: updateTrack(state.sensors, { ...sample, seen: now }, 'id') }
    case 'spectrum':
      return {
        ...state,
        frames: state.frames + 1,
        bursts:
          cfg.job === 'hunt'
            ? detect(state.bursts, peaks(sample.bins, cfg.hz, cfg.bw), now)
            : state.bursts
      }
    default:
      return state
  }
}
