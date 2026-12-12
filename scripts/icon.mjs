// Orange dial marks on the console ground. No image build dependency.
import { crc32, deflateSync } from 'node:zlib'
import { writeFileSync } from 'node:fs'
const u32 = (n) => {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(n)
  return b
}
const chunk = (tag, data) => {
  const pair = Buffer.concat([Buffer.from(tag), data])
  return Buffer.concat([u32(data.length), pair, u32(crc32(pair))])
}
const size = 512,
  pixels = Buffer.alloc(size * (size * 4 + 1))
for (let y = 0; y < size; y++) {
  for (let x = 0; x < size; x++) {
    const dx = Math.max(0, Math.abs(x - 255.5) - 181),
      dy = Math.max(0, Math.abs(y - 255.5) - 181)
    const u = (x + 0.5 - 26) / 10,
      v = (y + 0.5 - 91) / 10
    const signal = [
      [9, 17],
      [3, 32],
      [13, 44],
      [19, 55]
    ].some(
      ([floor, b]) => v >= floor && v < 31 && u >= 0 && u + v / 2 >= b - 6.5 && u + v / 2 < b + 0.5
    )
    const offset = y * (size * 4 + 1) + 1 + x * 4
    const color = signal ? [255, 99, 41] : [21, 28, 34]
    pixels.set([...color, Math.round(255 * Math.max(0, Math.min(1, 74 - Math.hypot(dx, dy))))], offset)
  }
}
writeFileSync(
  'packaging/icon.png',
  Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([u32(size), u32(size), Buffer.from([8, 6, 0, 0, 0])])),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0))
  ])
)
