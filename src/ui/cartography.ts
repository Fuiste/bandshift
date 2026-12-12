import type { State } from '../domain.ts'

export type Center = State['center']
export type Extent = Readonly<{ east: number; south: number }>
export type ChartRequest = { center: Center; bounds: Extent }
export type ChartResult = { regional: ImageBitmap; detail: ImageBitmap }
export const closeUp: Extent = { east: 80, south: 64 }

// Size from the widest range, never the instantaneous zoom. Most resizes stay
// inside the original chart. Extra wide or tall displays grow in 128 NM steps.
export const coverage = (width: number, height: number): Extent => {
  const unit = 210 / Math.min(width, height)
  const fit = (length: number) => 128 * Math.ceil((length * unit + 8) / 128)
  return { east: Math.max(512, fit(width)), south: Math.max(256, fit(height)) }
}

export const includes = (a: Extent, b: Extent) => a.east >= b.east && a.south >= b.south
export const sameCenter = (a: Center, b: Center) => a.lat === b.lat && a.lon === b.lon
