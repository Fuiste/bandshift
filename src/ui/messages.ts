import type { Config, Entry, Inputs, Memory, Plan } from '../domain.ts'
import type { Snapshot } from '../contract.ts'
import type { DesktopEvent, DesktopReply } from '../bridge.ts'
import type { Preview } from './memories.ts'
import { isPage, modes, toggles, type ViewMessage, type Page } from './model.ts'
import { projects } from './projects.ts'

const dialogs = [
  'note',
  'tune',
  'center',
  'memory',
  'huntRange',
  'command',
  'shortcuts',
  'iq',
  'sources',
  'inputs',
  'stop'
] as const
type DialogName = (typeof dialogs)[number]
export type Dialog =
  | { kind: DialogName; config: Config }
  | { kind: 'handoff'; plan: Plan; destination?: Page }
  | { kind: 'preview'; entry: Entry }
  | { kind: 'replay'; entry: Entry; stopFile: boolean; revision: number }
  | { kind: 'import'; preview: Preview; revision: number }
  | { kind: 'error'; message: string }

const simple = [
  'mapRange',
  'retry',
  'close',
  'accept',
  'import',
  'selectImports',
  'clearImports',
  'merge',
  'rescan',
  'browse',
  'direct',
  'auto',
  'power',
  'stop',
  'return',
  'adsb'
] as const
const local = [
  'plates',
  'instrument',
  'saveLab',
  'reference',
  'resetLab',
  'openLab',
  'pin',
  'applyReplay',
  'mem',
  'clip',
  'listen',
  'mute'
] as const
const numeric = [
  'zoom',
  'mapZoom',
  'threshold',
  'burst',
  'stepBy',
  'bw',
  'gain',
  'squelch',
  'step',
  'hz',
  'openBurst',
  'bookmark',
  'volume',
  'rewind'
] as const
const identifiers = ['flight', 'entry', 'source', 'preview', 'replay', 'reveal', 'recall'] as const
type Mode = (typeof modes)[number]
type Tune = { hz: number; mode: Mode }
type Plain<T extends string> = { [K in T]: { type: K } }[T]
type Val<T extends string, V> = { [K in T]: { type: K; value: V } }[T]
export type Intent =
  | ViewMessage
  | Plain<(typeof simple)[number] | (typeof local)[number]>
  | Val<(typeof numeric)[number], number>
  | Val<(typeof identifiers)[number], string>
  | { type: 'dialog'; value: DialogName }
  | { type: 'mode'; value: Mode }
  | { type: 'record'; value: 'iq' | 'audio' }
  | { type: 'hunt'; value?: { hz: number; bw: number } }
  | { type: 'manual'; value: Tune }
  | { type: 'memory'; value: Memory }
  | { type: 'center'; value: Snapshot['center'] }
  | { type: 'inputs'; value: Inputs }
  | { type: 'note'; value: { name: string; detail: string } }
  | { type: 'dial'; value: number }

export type Result =
  | { kind: 'snapshot'; state: Snapshot; notice?: string; then?: DialogName }
  | { kind: 'applied'; state: Snapshot; destination?: Page }
  | { kind: 'planned'; plan: Plan; destination?: Page }
  | { kind: 'bookmarks'; incoming: DesktopReply<{ op: 'import' }> }
  | { kind: 'audio'; entry: Entry; wav: ArrayBuffer }
  | { kind: 'file'; path: string }
  | { kind: 'done' }
  | { kind: 'failed'; message: string }

export type Message =
  | Intent
  | Exclude<DesktopEvent, { type: 'audio' | 'spectrum' }>
  | { type: 'reply'; id: number; result: Result }
  | { type: 'tunePending' }
  | { type: 'merged'; bank: readonly Memory[] }
  | { type: 'failed'; message: string }

const has = <T extends string>(options: readonly T[], raw: string): raw is T =>
  options.some((x) => x === raw)
export function button(name: string, value = ''): Intent | undefined {
  if (has(simple, name)) return { type: name }
  if (has(local, name)) return { type: name }
  if (has(identifiers, name) && value) return { type: name, value }
  if (has(numeric, name) && value && Number.isFinite(+value)) return { type: name, value: +value }
  switch (name) {
    case 'dialog':
      return has(dialogs, value) ? { type: name, value } : undefined
    case 'toggle':
      return has(toggles, value) ? { type: name, value } : undefined
    case 'page': {
      const p = +value
      return isPage(p) ? { type: name, value: p } : undefined
    }
    case 'experiment':
      return projects[+value] ? { type: name, value: +value } : undefined
    case 'mode':
      return has(modes, value) ? { type: name, value } : undefined
    case 'hunt':
      return { type: name }
    case 'record':
      return { type: name, value: value === 'iq' ? 'iq' : 'audio' }
  }
}

// Only recognized form fields cross into the application. MHz/kHz conversion is
// kept here so the entire update loop and station protocol operate in Hz.
export function submit(name: string, fields: FormData): Intent | undefined {
  const get = (key: string) => String(fields.get(key) ?? '')
  const hz = Math.round(+get('freq') * 1e6)
  const mode = get('mode')
  switch (name) {
    case 'note':
      return { type: name, value: { name: get('name').trim(), detail: get('detail').trim() } }
    case 'import':
      return { type: 'merge' }
    case 'center':
      return { type: name, value: { lat: +get('lat'), lon: +get('lon') } }
    case 'inputs':
      return {
        type: name,
        value: {
          tcp: get('tcp'),
          soapy: get('soapy'),
          sbs: get('sbs'),
          file: get('file'),
          fileHz: Math.round(+get('fileHz') * 1e6)
        }
      }
    case 'huntRange':
      return { type: 'hunt', value: { hz, bw: Math.round(+get('span') * 1000) } }
    case 'memory':
      return has(modes, mode) ? { type: name, value: { name: get('tag').trim(), hz, mode } } : undefined
    case 'tune':
      return has(modes, mode) ? { type: 'manual', value: { hz, mode } } : undefined
  }
}
