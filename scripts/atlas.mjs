// Offline flight chart. Natural Earth 1:10m vectors are public domain.
// https://www.naturalearthdata.com/about/terms-of-use/
// Usage: node scripts/atlas.mjs PATH_TO_GEOJSON
// Original files: https://github.com/nvkelso/natural-earth-vector/tree/master/geojson
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const sources = [
  ['land', '1ac90796408bc6ad6911d69448485d3c4dbf2190370080368a09976e1c9f7416'],
  ['lakes', '2d036f53dedec578001c5c30c2959ee7d4eebc1306900fa4367c49929ec8f2d9'],
  ['lakes_north_america', '76f49d4b698f3529e690136a989713bcd3c028ade150346f4b358de9815cfc43'],
  ['urban_areas', '5136ffd816a9b28c0f295e6797b4c03eaa421be80d78b90f542db4a932dd4497'],
  ['rivers_lake_centerlines', 'bb854a900ecbd3b408df46d5e16e3e0f974ba55993f9d8b5c26e855273c0905a'],
  ['roads', '66a0c7b438e92fd124822cc5921cfa11042f48c294ade5e0f03f2c6640fd0248'],
  [
    'admin_1_states_provinces_lines',
    '1a1f30ccaaf4cc9c4bde34266f0b8cbb955d3a4cf254b756912255f2ec7c75b6'
  ],
  ['admin_0_boundary_lines_land', '74d9c16229c095fde65943a9919e337682f044bcebccb120764f38edf3b70f4a']
]
const input = process.argv[2]
if (!input) throw Error('Pass the directory containing ne_10m_*.geojson files')

// Clip filled rings to 5° cells, preserving holes. Shared cuts are not shorelines.
// Keep line fragments separate so a river that leaves and returns never gets a chord.
function clip(points, axis, edge, side, closed) {
  if (!points.length) return []
  const result = []
  let a = closed ? points.at(-1) : null
  for (const b of points) {
    if (!b) {
      if (!closed) result.push(null)
      a = null
      continue
    }
    const inside = side * (b[axis] - edge) >= 0
    if (a && side * (a[axis] - edge) >= 0 !== inside) {
      const k = (edge - a[axis]) / (b[axis] - a[axis])
      const p = [edge, edge]
      p[1 - axis] = a[1 - axis] + (b[1 - axis] - a[1 - axis]) * k
      result.push(p)
      if (!closed && !inside) result.push(null)
    }
    if (inside) result.push(b)
    a = b
  }
  return result
}
const cells = Array.from({ length: 72 * 36 }, () => [])
function split(shape, layer, closed, axis = 0, west = 0) {
  let lo = Infinity,
    hi = -Infinity
  for (const p of shape)
    if (p) {
      lo = Math.min(lo, p[axis])
      hi = Math.max(hi, p[axis])
    }
  const limit = axis === 0 ? 180 : 90
  for (let base = Math.max(-limit, 5 * Math.floor(lo / 5)); base < limit && base <= hi; base += 5) {
    let piece = shape
    if (lo < base) piece = clip(piece, axis, base, 1, closed)
    if (hi > base + 5) piece = clip(piece, axis, base + 5, -1, closed)
    if (piece.length < 2) continue
    if (axis === 0) {
      split(piece, layer, closed, 1, base)
      continue
    }
    const out = cells[((base + 90) / 5) * 72 + (west + 180) / 5]
    const path = []
    function flush() {
      if (path.length >= (closed ? 6 : 4)) {
        if (path.length / 2 > 65535) throw Error('oversized path')
        out.push(layer, path.length / 2)
        for (const v of path) out.push(v)
      }
      path.length = 0
    }
    for (const p of piece) {
      if (!p) {
        flush()
        continue
      }
      const x = Math.round((p[0] - west) * 1e4),
        y = Math.round((p[1] - base) * 1e4)
      if (x < 0 || x > 50000 || y < 0 || y > 50000) throw Error('bad cell')
      if (path.at(-2) !== x || path.at(-1) !== y) path.push(x, y)
    }
    flush()
  }
}
for (const [layer, [name, hash]] of sources.entries()) {
  const file = 'ne_10m_' + name + '.geojson'
  const raw = readFileSync(join(input, file))
  if (createHash('sha256').update(raw).digest('hex') !== hash)
    throw Error('Unexpected source revision: ' + file)
  for (const { geometry: g, properties: p } of JSON.parse(raw).features) {
    if (name === 'roads' && p.type !== 'Major Highway' && p.type !== 'Beltway') continue
    if (name === 'urban_areas' && p.area_sqkm < 25) continue
    if (!g) continue
    const polygons = g.type.endsWith('Polygon')
    const paths =
      g.type === 'MultiPolygon'
        ? g.coordinates.flat()
        : g.type === 'LineString'
          ? [g.coordinates]
          : g.coordinates
    for (const path of paths) split(path, layer, polygons)
  }
}
// Little-endian uint32 offsets (in 16-bit words), followed by per-cell
// records of [layer, vertex count, x0, y0, ...] in 0.0001-degree units.
const index = Buffer.alloc((cells.length + 1) * 4)
const data = Buffer.alloc(cells.reduce((sum, cell) => sum + cell.length * 2, 0))
let words = 0
for (const [id, cell] of cells.entries()) {
  index.writeUInt32LE(words, id * 4)
  for (const n of cell) data.writeUInt16LE(n, words++ * 2)
}
index.writeUInt32LE(words, cells.length * 4)
writeFileSync(new URL('../src/ui/world.atlas', import.meta.url), Buffer.concat([index, data]))
console.log('atlas bytes', index.length + data.length)
