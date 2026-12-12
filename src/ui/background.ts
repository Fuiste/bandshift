import type { ChartLoader } from './chart.ts'
import { closeUp, coverage, includes, sameCenter, type Center, type Extent } from './cartography.ts'
import type { project } from './projection.ts'

type Projection = ReturnType<typeof project>
type Request = { center: Center; bounds: Extent }
type Layer = { regional: HTMLCanvasElement; detail: HTMLCanvasElement; bounds: Extent }

function texture(bitmap: ImageBitmap, className: string) {
  const canvas = document.createElement('canvas')
  canvas.className = className
  canvas.setAttribute('aria-hidden', 'true')
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  canvas.style.width = canvas.width + 'px'
  canvas.style.height = canvas.height + 'px'
  canvas.getContext('bitmaprenderer')!.transferFromImageBitmap(bitmap)
  return canvas
}

function align(canvas: HTMLCanvasElement, bounds: Extent, nm: number, w: number, h: number) {
  const dx = bounds.east * nm,
    dy = bounds.south * nm
  canvas.style.transform = `translate3d(${w / 2 - dx}px,${h / 2 - dy}px,0) scale(${(2 * dx) / canvas.width},${(2 * dy) / canvas.height})`
}

// The local 1000 × 1400 Puget Sound chart is north-up at its own origin.
// Transform its two axes into the station plane, including meridian convergence.
function localChart(
  image: HTMLImageElement,
  { point, nm }: Projection,
  zoom: number,
  w: number,
  h: number
) {
  const [x, y] = point(47.57, -122.38)
  const outside = zoom <= 0.25 || x < -55 * nm || y < -55 * nm || x > w + 55 * nm || y > h + 55 * nm
  image.hidden = outside
  if (outside) return
  const [e, f] = point(47.57, -122.38 + 0.74)
  const [u, v] = point(47.57, -122.38 - 0.74)
  const [g, j] = point(47.57 + 1.48 * 0.674 * 0.7, -122.38)
  const [r, t] = point(47.57 - 1.48 * 0.674 * 0.7, -122.38)
  const a = (e - u) / 1000,
    b = (f - v) / 1000,
    c = (r - g) / 1400,
    d = (t - j) / 1400
  image.style.transform = `matrix(${a},${b},${c},${d},${x - 500 * a - 700 * c},${y - 500 * b - 700 * d})`
  image.style.opacity = String(Math.min(1, (zoom - 0.25) / 0.4))
}

// Keep a single station chart across view mounts. While growing it on resize,
// leave the smaller chart in place. Never show a previous station's geography.
export function background(load: ChartLoader, repaint: () => void, notify: (message: string) => void) {
  let requested: Request | undefined
  let layer: Layer | undefined
  let retryAt = 0
  const dropLayers = () => {
    layer?.regional.remove()
    layer?.detail.remove()
    layer = undefined
  }
  return (
    el: HTMLCanvasElement,
    center: Center,
    projection: Projection,
    zoom: number,
    w: number,
    h: number
  ) => {
    const map = el.parentElement!
    const target = coverage(w, h)
    if (requested && !sameCenter(requested.center, center)) {
      dropLayers()
      requested = undefined
      retryAt = 0
    }
    if (
      !requested ||
      !includes(requested.bounds, target) ||
      (retryAt && performance.now() >= retryAt)
    ) {
      retryAt = 0
      const bounds = {
        east: Math.max(target.east, requested?.bounds.east ?? 0),
        south: Math.max(target.south, requested?.bounds.south ?? 0)
      }
      const next = { center, bounds }
      requested = next
      load(
        center,
        bounds,
        ({ regional, detail }) => {
          if (next !== requested) {
            regional.close()
            detail.close()
            return
          }
          dropLayers()
          layer = { regional: texture(regional, 'atlas'), detail: texture(detail, 'detail'), bounds }
          repaint()
        },
        (message) => {
          retryAt = performance.now() + 5000
          notify(message)
        },
        layer !== undefined
      )
    }
    if (layer) {
      const { regional, detail, bounds } = layer
      if (regional.parentElement !== map) map.prepend(regional, detail)
      const { nm } = projection
      const fit = 2 * nm * Math.min(closeUp.east / w, closeUp.south / h)
      const opacity = Math.min(1, Math.max(0, (fit - 1) * 3))
      regional.style.opacity = opacity === 1 ? '0' : '1'
      detail.style.opacity = String(opacity)
      if (opacity < 1) align(regional, bounds, nm, w, h)
      if (opacity > 0) align(detail, closeUp, nm, w, h)
    }
    const image = el.previousElementSibling
    if (image instanceof HTMLImageElement) localChart(image, projection, zoom, w, h)
    map.classList.toggle('regional', zoom < 0.5)
  }
}
