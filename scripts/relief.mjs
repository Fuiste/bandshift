// node scripts/relief.mjs [directory of cached <row>.dods strips]
// Uses curl (~66 MB) and Node's built-ins. The chart runs offline.
//
// NOAA National Centers for Environmental Information (2022). ETOPO 2022
// 15 Arc-Second Global Relief Model. Pacific Northwest, ice surface, 41–54° N,
// 133–111° W. https://doi.org/10.25921/fd45-gt74 via NOAA OceanWatch ERDDAP.
// Accessed 2026-12-12. Pixel centers x = (lon + 133) * 240 - 0.5,
// y = (54 - lat) * 240 - 0.5. Intensity represents shaded relief.
// Free use and redistribution, no warranty. Unsuitable for legal use or navigation.
// https://oceanwatch.pifsc.noaa.gov/erddap/info/ETOPO_2022_v1_15s/index.html
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'

const dataset = 'https://oceanwatch.pifsc.noaa.gov/erddap/griddap/ETOPO_2022_v1_15s.dods'
// Check the source floats independently of any changes to NOAA's response headers.
const expected = '364a63b3c8e190829739d297719a9932ce037f346fd45dd4c856601eab2b9e46'
const cells = 240
const west = -133,
  north = 54
const width = 22 * cells,
  height = 13 * cells
const rows = height / 4
const meters = 111195 / cells
const cache = process.argv[2]

// ERDDAP orders latitude south-to-north, longitude from 0 to 360 degrees.
// Each DAP2 grid contains three counted big-endian arrays: z, latitude, longitude.
function elevations() {
  const elevation = new Float32Array(width * height)
  const hash = createHash('sha256')
  const column = (west + 360) * cells
  for (let y = 0; y < height; y += rows) {
    const row = (90 + north) * cells - y - rows
    const slice = (start, size) => '%5B' + start + ':1:' + (start + size - 1) + '%5D'
    const url = dataset + '?z' + slice(row, rows) + slice(column, width)
    const data = cache
      ? readFileSync(join(cache, row + '.dods'))
      : execFileSync(
          'curl',
          [
            '--disable',
            '--silent',
            '--show-error',
            '--fail',
            '--max-time',
            '180',
            '--max-filesize',
            '16600000',
            url
          ],
          { maxBuffer: 16600000 }
        )
    const tag = '\nData:\n'
    const start = data.indexOf(tag) + tag.length
    const count = width * rows
    const z = start + 8
    const lat = z + count * 4 + 8
    const lon = lat + rows * 8 + 8
    if (
      start < tag.length ||
      data.length !== lon + width * 8 ||
      data.readUInt32BE(start) !== count ||
      data.readUInt32BE(lat - 4) !== rows ||
      data.readUInt32BE(lon - 4) !== width
    )
      throw Error('Unexpected grid dimensions at ' + url)
    function verify(offset, size, origin) {
      for (let i = 0; i < size; i++)
        if (Math.abs(data.readDoubleBE(offset + i * 8) - origin - (i + 0.5) / cells) > 1e-8)
          throw Error('Unexpected cell coordinates at ' + url)
    }
    verify(lat, rows, row / cells - 90)
    verify(lon, width, west + 360)
    hash.update(data.subarray(z, z + count * 4))
    for (let j = 0; j < rows; j++) {
      const target = (y + rows - 1 - j) * width
      for (let x = 0; x < width; x++) {
        const value = data.readFloatBE(z + (j * width + x) * 4)
        if (!(value >= -11000 && value <= 5000)) throw Error('Invalid elevation at ' + url)
        elevation[target + x] = Math.max(0, value)
      }
    }
  }
  if (hash.digest('hex') !== expected) throw Error('Elevation data changed. Review the NOAA source.')
  return elevation
}

// Combine local slope with gentler, broad-scale terrain. The lower frequencies
// keep mountain ranges legible as the chart zooms out. Rectangular moving means
// use a summed-area table, so no individual tiles have their own lighting.
function relief(z) {
  const pixels = Buffer.alloc((width + 1) * height)
  const pitch = width + 1
  const sum = new Float64Array(pitch * (height + 1))
  for (let y = 0; y < height; y++) {
    let line = 0
    for (let x = 0; x < width; x++) {
      line += z[y * width + x]
      const i = (y + 1) * pitch + x + 1
      sum[i] = line + sum[i - pitch]
    }
  }
  function mean(x, y, r) {
    const left = Math.max(0, x - r),
      right = Math.min(width, x + r + 1)
    const top = Math.max(0, y - r),
      bottom = Math.min(height, y + r + 1)
    return (
      (sum[bottom * pitch + right] -
        sum[bottom * pitch + left] -
        sum[top * pitch + right] +
        sum[top * pitch + left]) /
      ((right - left) * (bottom - top))
    )
  }
  for (let y = 0; y < height; y++) {
    const lat = north - (y + 0.5) / cells
    const east = meters * Math.cos((lat * Math.PI) / 180)
    for (let x = 0; x < width; x++) {
      const i = y * width + x
      const out = y * pitch + x + 1
      if (!z[i]) {
        pixels[out] = 128
        continue
      }
      // In image coordinates increasing x/y means east/south. A slope rising
      // in those directions faces the north-west light. Neutral gray is 128.
      let dx = 0,
        dy = 0
      for (const step of [1, 4, 12]) {
        const left = Math.max(0, x - step),
          right = Math.min(width - 1, x + step)
        const top = Math.max(0, y - step),
          bottom = Math.min(height - 1, y + step)
        const weight = step === 1 ? 0.58 : step === 4 ? 0.28 : 0.14
        const r = step - 1
        dx += (weight * (mean(right, y, r) - mean(left, y, r))) / ((right - left) * east)
        dy += (weight * (mean(x, bottom, r) - mean(x, top, r))) / ((bottom - top) * meters)
      }
      const slope = 8 * (dx * dx + dy * dy)
      const shade =
        128 +
        108 * Math.tanh(3.2 * (dx + dy)) -
        (18 * slope) / (1 + slope) +
        14 * Math.min(1, z[i] / 2400)
      pixels[out] = Math.max(0, Math.min(252, 4 * Math.round(shade / 4)))
    }
  }
  return pixels
}

// 8-bit grayscale PNG, no color conversion or profile.
function u32(n) {
  const data = Buffer.alloc(4)
  data.writeUInt32BE(n)
  return data
}
function chunk(tag, data) {
  const contents = Buffer.concat([Buffer.from(tag), data])
  return Buffer.concat([u32(data.length), contents, u32(crc32(contents))])
}
const png = Buffer.concat([
  Buffer.from('89504e470d0a1a0a', 'hex'),
  chunk('IHDR', Buffer.concat([u32(width), u32(height), Buffer.from([8, 0, 0, 0, 0])])),
  chunk('IDAT', deflateSync(relief(elevations()), { level: 9 })),
  chunk('IEND', Buffer.alloc(0))
])
writeFileSync(new URL('../src/ui/relief.png', import.meta.url), png)
console.log('PNG bytes', png.length)
