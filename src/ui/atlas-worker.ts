import packed from './world.atlas'
import shadedTerrain from './pnw.relief'
import { coordinates } from './projection.ts'
import { closeUp, type Extent, type ChartRequest, type ChartResult } from './cartography.ts'

// See scripts/atlas.mjs for the cell index and path encoding. Only project
// cells touching the regional canvas. Distances remain in nautical miles.
const count = 72 * 36
const index = new Uint32Array(packed.buffer, packed.byteOffset, count + 1)
const words = new Uint16Array(packed.buffer, packed.byteOffset + index.byteLength)
type Plane = ReturnType<typeof coordinates>

function geometry({ offset }: Plane, east: number, south: number) {
  const land = new Path2D(),
    lakes = new Path2D(),
    smaller = new Path2D(),
    urban = new Path2D(),
    rivers = new Path2D(),
    roads = new Path2D(),
    states = new Path2D(),
    countries = new Path2D()
  const layers = [land, lakes, smaller, urban, rivers, roads, states, countries]
  const shore = new Path2D()
  for (let cell = 0; cell < count; cell++) {
    const lon = (cell % 72) * 5 - 180,
      lat = Math.floor(cell / 72) * 5 - 90
    const [cx, cy] = offset(lat + 2.5, lon + 2.5)
    if (Math.abs(cx) > east + 240 || Math.abs(cy) > south + 240) continue
    let i = index[cell]!
    while (i < index[cell + 1]!) {
      const id = words[i++]!,
        n = words[i++]!,
        path = layers[id]!
      const polygon = id <= 3
      const start = i
      i += 2 * n
      let x0 = 0,
        y0 = 0
      for (let j = 0; j < n + (polygon ? 1 : 0); j++) {
        const position = start + 2 * (j % n)
        const x = words[position]!,
          y = words[position + 1]!
        const [u, v] = offset(lat + y / 1e4, lon + x / 1e4)
        if (j === 0) {
          path.moveTo(u, v)
          if (id < 3) shore.moveTo(u, v)
        } else {
          const cut =
            polygon &&
            ((x0 === x && (x === 0 || x === 50000)) || (y0 === y && (y === 0 || y === 50000)))
          // Subdivide long boundaries and clipped cell edges. Straight chords
          // across 5° would cut corners and leave gaps between neighboring fills.
          const steps = Math.ceil(Math.max(Math.abs(x - x0), Math.abs(y - y0)) / 1000)
          for (let k = 1; k < steps; k++) {
            const [a, b] = offset(
              lat + (y0 + ((y - y0) * k) / steps) / 1e4,
              lon + (x0 + ((x - x0) * k) / steps) / 1e4
            )
            path.lineTo(a, b)
            if (id < 3 && !cut) shore.lineTo(a, b)
          }
          path.lineTo(u, v)
          if (id < 3) {
            if (cut) shore.moveTo(u, v)
            else shore.lineTo(u, v)
          }
        }
        x0 = x
        y0 = y
      }
      if (polygon) path.closePath()
    }
  }
  return { land, lakes, smaller, urban, rivers, roads, states, countries, shore }
}

// ETOPO samples are cell-centered, 240 pixels/degree, north at the top.
// Interpolate the inverse projection in short spans, outside the frame loop.
function reliefImage(dataGrid: Uint8Array, plane: Plane, width: number, height: number, scale: number) {
  const cols = 5280,
    rows = 3120
  const out = new OffscreenCanvas(width, height)
  const ctx = out.getContext('2d', { willReadFrequently: true })!
  const pixels = ctx.createImageData(width, height)
  const data = pixels.data
  for (let y = 0; y < height; y++) {
    const line = (x: number) =>
      plane.inverse((x + 0.5 - width / 2) / scale, (y + 0.5 - height / 2) / scale)
    let [a, b] = line(0)
    for (let x = 0; x < width; x += 16) {
      const [c, d] = line(x + 16)
      for (let k = 0; k < 16 && x + k < width; k++) {
        const u = (b + 133 + ((d - b) * k) / 16) * 240 - 0.5,
          v = (54 - a - ((c - a) * k) / 16) * 240 - 0.5
        const col = Math.floor(u),
          row = Math.floor(v)
        let light = 0
        if (col >= 0 && col < cols - 1 && row >= 0 && row < rows - 1) {
          const i = row * cols + col,
            j = i + cols,
            fx = u - col,
            fy = v - row
          const top = dataGrid[i]! * (1 - fx) + dataGrid[i + 1]! * fx
          const bottom = dataGrid[j]! * (1 - fx) + dataGrid[j + 1]! * fx
          const fade = Math.min(1, u / 128, v / 128, (cols - u) / 128, (rows - v) / 128)
          light = (top * (1 - fy) + bottom * fy - 128) * 0.16 * fade
        }
        const pos = 4 * (y * width + x + k)
        data[pos] = 38 + light
        data[pos + 1] = 52 + light
        data[pos + 2] = 63 + light
        data[pos + 3] = 255
      }
      a = c
      b = d
    }
  }
  ctx.putImageData(pixels, 0, 0)
  return out
}

function render({ center, bounds }: ChartRequest, relief?: Uint8Array): ChartResult {
  const plane = coordinates(center)
  const paths = geometry(plane, bounds.east, bounds.south)
  const scale = Math.min(3, 2048 / Math.max(bounds.east, bounds.south))
  const terrain = relief
    ? reliefImage(
        relief,
        plane,
        Math.round(2 * bounds.east * scale),
        Math.round(2 * bounds.south * scale),
        scale
      )
    : undefined

  // Reuse the projected paths and elevation raster. The two levels differ
  // in vector resolution and stroke weights, never in geographic position.
  function draw({ east, south }: Extent, density: number, pen: number) {
    const width = Math.round(2 * east * density),
      height = Math.round(2 * south * density)
    const canvas = new OffscreenCanvas(width, height)
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!
    ctx.translate(width / 2, height / 2)
    ctx.scale(width / (2 * east), height / (2 * south))
    ctx.lineJoin = 'round'
    const fill = (path: Path2D, color: string) => {
      ctx.fillStyle = color
      ctx.fill(path, 'evenodd')
    }
    const stroke = (path: Path2D, color: string, lineWidth: number, dash: number[] = []) => {
      ctx.setLineDash(dash.map((d) => d * pen))
      ctx.strokeStyle = color
      ctx.lineWidth = lineWidth * pen
      ctx.stroke(path)
    }
    ctx.save()
    ctx.clip(paths.land, 'evenodd')
    if (terrain) ctx.drawImage(terrain, -bounds.east, -bounds.south, 2 * bounds.east, 2 * bounds.south)
    else fill(paths.land, '#26343f')
    fill(paths.urban, '#61748770')
    stroke(paths.roads, '#bec8c45e', 0.5)
    stroke(paths.rivers, '#0d1c2b', 0.7)
    fill(paths.lakes, '#101820')
    fill(paths.smaller, '#101820')
    ctx.restore()
    ctx.globalCompositeOperation = 'destination-over'
    ctx.fillStyle = '#101820'
    ctx.fillRect(-east, -south, east * 2, south * 2)
    ctx.globalCompositeOperation = 'source-over'
    stroke(paths.shore, '#7398ad28', 2.2)
    stroke(paths.shore, '#b5c9d094', 0.48)
    stroke(paths.states, '#d0d9dc80', 0.54, [4, 2])
    stroke(paths.countries, '#e6d8c5bb', 0.78, [7, 2, 1, 2])
    return canvas.transferToImageBitmap()
  }
  return { regional: draw(bounds, scale, 1), detail: draw(closeUp, 16, 0.22) }
}

async function unpack() {
  const stream = new Blob([shadedTerrain]).stream().pipeThrough(new DecompressionStream('deflate'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

self.addEventListener('message', async (event: MessageEvent<ChartRequest>) => {
  const { lat, lon } = event.data.center
  const nearby = lat > 34 && lat < 61 && lon > -153 && lon < -91
  const relief = nearby ? await unpack().catch(() => undefined) : undefined
  try {
    const result = render(event.data, relief)
    self.postMessage(result, { transfer: [result.regional, result.detail] })
  } catch {
    self.postMessage(null)
  }
})
