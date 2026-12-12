import { join } from 'node:path'
import { audioRate } from './domain.ts'

export function wavHeader(length: number) {
  const b = Buffer.alloc(44)
  b.write('RIFF')
  b.writeUInt32LE(length + 36, 4)
  b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(1, 22)
  b.writeUInt32LE(audioRate, 24)
  b.writeUInt32LE(audioRate * 2, 28)
  b.writeUInt16LE(2, 32)
  b.writeUInt16LE(16, 34)
  b.write('data', 36)
  b.writeUInt32LE(length, 40)
  return b
}
export const captureFolder = (dir: string) => join(dir, 'captures')
