import type { Memory, Mode } from './domain.ts'

// Numeric modes in SDR++ frequency_manager. DSB and RAW have no lossless
// counterpart in listening memories, so surface them in the preview.
// https://github.com/AlexandreRouma/SDRPlusPlus/blob/master/misc_modules/frequency_manager/src/main.cpp
const modes: readonly (Mode | undefined)[] = ['NFM', 'WFM', 'AM', undefined, 'USB', 'CW', 'LSB']
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export function previewBookmarks(data: unknown, bank: readonly Memory[]) {
  if (!object(data)) throw Error('Expected an SDR++ frequency manager file')
  const groups = object(data.lists) ? Object.values(data.lists) : object(data.bookmarks) ? [data] : null
  if (!groups) throw Error('Missing SDR++ lists or bookmarks')
  const add: Memory[] = []
  const skipped: { name: string; reason: string }[] = []
  const names = new Set(bank.map((x) => x.name.toLowerCase()))
  const pairs = new Set(bank.map((x) => x.hz + '/' + x.mode))
  for (const group of groups) {
    if (!object(group)) throw Error('Invalid SDR++ list')
    const entries = group.bookmarks ?? group
    if (!object(entries)) throw Error('Invalid SDR++ bookmarks')
    for (const [raw, value] of Object.entries(entries)) {
      const name = raw.trim()
      const reject = (reason: string) => skipped.push({ name, reason })
      if (!name || name.length > 128 || /[\u0000-\u001f]/u.test(name) || !object(value)) {
        reject('invalid bookmark')
        continue
      }
      const hz = value.frequency
      const mode = typeof value.mode === 'number' ? modes[value.mode] : undefined
      if (!mode) reject('unsupported mode')
      else if (typeof hz !== 'number' || !Number.isInteger(hz) || hz < 1 || hz > 4_200_000_000)
        reject('invalid frequency')
      else if (names.has(name.toLowerCase())) reject('duplicate name')
      else if (pairs.has(hz + '/' + mode)) reject('duplicate frequency and mode')
      else if (bank.length + add.length >= 512) reject('memory bank full')
      else {
        add.push({ name, hz, mode })
        names.add(name.toLowerCase())
        pairs.add(hz + '/' + mode)
      }
    }
  }
  return { add, skipped }
}
export const parseBookmarks = (data: unknown): Memory[] => previewBookmarks(data, []).add
