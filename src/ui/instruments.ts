// Convert encoded dBFS bins to linear power before integrating. The comparison
// is dimensionless. Neither antenna temperature nor Doppler velocity is implied.
const db = Uint8Array.from({ length: 256 }, (_, n) => n)
const powers = Float64Array.from(db, (n) => 10 ** (((n * 128) / 255 - 128) / 10))
export function integrator(size: number) {
  const sum = new Float64Array(size)
  let count = 0
  return {
    get count() {
      return count
    },
    add(bins: Uint8Array) {
      if (bins.length !== size) throw new RangeError('FFT length changed')
      for (let i = 0; i < size; i++) sum[i] = sum[i]! + powers[bins[i]!]!
      count++
    },
    snapshot(reference?: Float64Array | null) {
      if (!count) return null
      return Float64Array.from(sum, (n, i) => 10 * Math.log10(n / count) - (reference?.[i] ?? 0))
    },
    clear() {
      sum.fill(0)
      count = 0
    }
  }
}

// Return the strongest local bin above the neighborhood median. A coarse
// spectral offset is useful for drift, but does not authenticate a downlink.
export function nearPeak(bins: Uint8Array, sampleRate: number, radius = 15000) {
  const spacing = sampleRate / bins.length
  const center = Math.floor(bins.length / 2)
  const half = Math.min(center - 1, Math.floor(radius / spacing))
  const band = Uint8Array.from(bins.subarray(center - half, center + half + 1))
  let index = 0
  for (let i = 1; i < band.length; i++) if (band[i]! > band[index]!) index = i
  const peak = band[index]
  const median = band.sort()[half]
  if (peak === undefined || median === undefined) return null
  const snr = ((peak - median) * 128) / 255
  if (snr < 8) return null
  return { offset: (index - half) * spacing, snr, spacing }
}

// 48 kHz sideband audio, 120 lines/min. Mix the 1900 Hz midpoint to baseband,
// reject its negative-frequency image and sum phase increments over 24 samples.
// State crosses chunk boundaries. Keep the last 20 minutes of completed lines.
export const faxWidth = 1000
export function faxReceiver() {
  const sampleRate = 48000
  const angle = (2 * Math.PI * 1900) / sampleRate
  const cos = Float64Array.from({ length: 480 }, (_, i) => Math.cos(i * angle))
  const sin = Float64Array.from({ length: 480 }, (_, i) => -Math.sin(i * angle))
  const alpha = 1 - Math.exp((-2 * Math.PI * 900) / sampleRate)
  const lines: Uint8ClampedArray[] = []
  let phase = 0,
    i1 = 0,
    q1 = 0,
    i2 = 0,
    q2 = 0,
    i3 = 0,
    q3 = 0
  let cursor = 0,
    pixel = 0,
    samples = 0,
    angleSum = 0,
    total = 0
  let line = new Uint8ClampedArray(faxWidth)
  return {
    get total() {
      return total
    },
    get rows() {
      return lines
    },
    push(bytes: Uint8Array) {
      const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      for (let n = 0; n + 1 < bytes.length; n += 2) {
        const sample = data.getInt16(n, true)
        i1 += alpha * (sample * cos[phase]! - i1)
        q1 += alpha * (sample * sin[phase]! - q1)
        i2 += alpha * (i1 - i2)
        q2 += alpha * (q1 - q2)
        const pastI = i3,
          pastQ = q3
        i3 += alpha * (i2 - i3)
        q3 += alpha * (q2 - q3)
        phase = (phase + 1) % 480
        if (i3 * i3 + q3 * q3 > 1)
          angleSum += Math.atan2(q3 * pastI - i3 * pastQ, i3 * pastI + q3 * pastQ)
        if (++samples === 24) {
          const shift = (angleSum * sampleRate) / (2 * Math.PI * samples)
          pixel = ((shift + 400) * 255) / 800
          angleSum = 0
          samples = 0
          line[cursor++] = pixel
          if (cursor === faxWidth) {
            lines.push(line)
            total++
            if (lines.length > 2400) lines.shift()
            line = new Uint8ClampedArray(faxWidth)
            cursor = 0
          }
        }
      }
    }
  }
}
export function lineOffset(phase: number, slant: number, absoluteRow: number) {
  return ((Math.round(phase + slant * absoluteRow) % faxWidth) + faxWidth) % faxWidth
}
