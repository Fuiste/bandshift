import type { Memory } from '../domain.ts'
import type { previewBookmarks } from '../import.ts'
type Incoming = ReturnType<typeof previewBookmarks>
type Row = Readonly<{ item: Memory; existing: Memory | undefined; kind: 'add' | 'same' | 'replace' }>
export type Preview = ReturnType<typeof previewMemories>
// Preserve every unchecked label and the order of existing memories.
const identity = (memory: Memory) => memory.hz + '/' + memory.mode
export function previewMemories(bank: readonly Memory[], incoming: Incoming | readonly Memory[]) {
  const entries = 'add' in incoming ? incoming.add : incoming
  const labels = new Map(bank.map((memory) => [memory.name.toLowerCase(), identity(memory)]))
  const skipped = [...('skipped' in incoming ? incoming.skipped : [])]
  const current = new Map(bank.map((memory) => [identity(memory), memory]))
  const seen = new Set<string>(),
    rows: Row[] = []
  for (const item of entries) {
    const key = identity(item)
    if (seen.has(key)) {
      skipped.push({ name: item.name, reason: 'duplicate frequency and mode' })
      continue
    }
    const label = item.name.toLowerCase()
    if (labels.has(label) && labels.get(label) !== key) {
      skipped.push({ name: item.name, reason: 'duplicate name' })
      continue
    }
    labels.set(label, key)
    seen.add(key)
    const existing = current.get(key)
    const kind = !existing ? 'add' : existing.name === item.name ? 'same' : 'replace'
    rows.push({ item, existing, kind })
  }
  return { rows, bank, skipped }
}
export function mergeMemories(preview: Preview, choices: ReadonlySet<number>) {
  const selected = preview.rows.filter((row, i) => choices.has(i) && row.kind !== 'same')
  const changes = new Map(selected.map((row) => [identity(row.item), row.item]))
  const additions = selected.filter((row) => row.kind === 'add')
  const original = preview.bank.map((memory) => changes.get(identity(memory)) ?? memory)
  return {
    bank: [...original, ...additions.map((row) => row.item)],
    added: additions.length,
    replaced: selected.length - additions.length
  }
}
