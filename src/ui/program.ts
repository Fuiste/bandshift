import type { ClientCommand, Config, Plan, Entry } from '../domain.ts'
import type { Snapshot } from '../contract.ts'
import {
  initialView,
  activeFlight,
  detections,
  selected,
  listening,
  task,
  jobs,
  mhz,
  update,
  pageFor,
  spectrumKey,
  type View,
  type Page
} from './model.ts'
import { previewMemories } from './memories.ts'
import { projects } from './projects.ts'
import type { Dialog, Message, Result } from './messages.ts'

type Write = Exclude<typeof ClientCommand.Type, { op: 'plan' | 'events' | 'apply' }>
type NextDialog = Extract<Dialog, { config: Config }>['kind']
export type Request =
  | { kind: 'station'; input: Write; notice?: string; then?: NextDialog }
  | { kind: 'plan'; config: Partial<Config>; destination?: Page }
  | { kind: 'apply'; plan: Plan; destination?: Page }
  | { kind: 'replay'; entry: Entry; stopFile: boolean; changeInput: boolean }
  | { kind: 'import' | 'browse' }
  | { kind: 'preview'; entry: Entry }
  | { kind: 'reveal'; id: string }
export type Local =
  | { kind: 'render' | 'map' | 'analysis' | 'listen' | 'mute' | 'reference' | 'saveLab' | 'resetLab' }
  | { kind: 'volume' | 'rewind'; value: number }
  | { kind: 'file'; path: string }
  | { kind: 'audio'; wav: ArrayBuffer }
  | { kind: 'merge' | 'clearImports' | 'selectImports' }
  | { kind: 'notice'; text: string }
export type Cmd = Local | { kind: 'debounce' } | { kind: 'request'; id: number; request: Request }
export type Model = Readonly<{
  state?: Snapshot
  view: View
  dialog?: Dialog
  offline?: string
  serial: number
  busy: boolean
  target?: number
  pending?: number
}>
export const initial: Model = { view: initialView, serial: 0, busy: false }
export type Transition = readonly [Model, ...Cmd[]]
const render: Local = { kind: 'render' }
const send = (model: Model, request: Request): Transition => {
  const id = model.serial + 1
  return [
    { ...model, busy: true, serial: id },
    { kind: 'request', id, request }
  ]
}
const problem = (m: Model, message: string): Transition =>
  m.state
    ? [{ ...m, dialog: { kind: 'error', message }, pending: undefined }]
    : [{ ...m, offline: message }, render]

function received(m: Model, state: Snapshot): Model {
  const old = m.state
  if (old && old.revision > state.revision) return m
  const flight = state.flights.some((f) => f.hex === m.view.flight)
    ? m.view.flight
    : (state.flights[0]?.hex ?? null)
  const reset = !old || spectrumKey(old) !== spectrumKey(state)
  return {
    ...m,
    state,
    offline: undefined,
    view: {
      ...m.view,
      flight,
      frozen: reset ? false : m.view.frozen,
      page: old ? m.view.page : pageFor(state.config.job)
    }
  }
}

function complete(m: Model, r: Result): Transition {
  const state = m.state
  switch (r.kind) {
    case 'failed':
      return problem(m, r.message)
    case 'done':
      return [m]
    case 'file':
      return [m, { kind: 'file', path: r.path }]
    case 'audio':
      return [
        { ...m, dialog: { kind: 'preview', entry: r.entry } },
        { kind: 'audio', wav: r.wav }
      ]
    case 'bookmarks':
      return state && r.incoming
        ? [
            {
              ...m,
              dialog: {
                kind: 'import',
                preview: previewMemories(state.bank, r.incoming),
                revision: state.revision
              }
            }
          ]
        : [m]
    case 'planned':
      if (r.plan.impacts.length)
        return [
          {
            ...m,
            dialog: { kind: 'handoff', plan: r.plan, destination: r.destination },
            pending: undefined,
            target: undefined
          }
        ]
      return send(m, { kind: 'apply', plan: r.plan, destination: r.destination })
    case 'applied': {
      const next = received(m, r.state),
        config = r.state.config
      const view = {
        ...next.view,
        page: r.destination ?? pageFor(config.job),
        full: next.view.full && config.job === 'listen',
        frozen: false
      }
      const model = { ...next, dialog: undefined, view }
      return r.state.error
        ? [model, render]
        : [model, render, { kind: 'notice', text: jobs[config.job] + ' · ' + mhz(config.hz) + ' MHz' }]
    }
    case 'snapshot': {
      const next = received(m, r.state)
      const dialog = r.then ? { kind: r.then, config: r.state.config } : undefined
      const model = { ...next, dialog }
      return r.notice ? [model, render, { kind: 'notice', text: r.notice }] : [model, render]
    }
  }
}

// A single request may be in flight. Control messages continue to update
// telemetry while a plan, file picker or station write is outstanding.
export function reduce(model: Model, msg: Message, now: number): Transition {
  const { state: s, view, dialog } = model
  switch (msg.type) {
    case 'status':
      return [received(model, msg.state)]
    case 'error':
    case 'disconnected': {
      const lost = msg.message === 'Station disconnected'
      if (msg.type === 'error' && !lost) return [model, { kind: 'notice', text: msg.message }]
      return problem(
        { ...initial, view, serial: model.serial + 1 },
        'Connection lost. ' +
          (lost ? '' : msg.message + ' ') +
          'Reconnect to check the receiver and any ongoing recording.'
      )
    }
    case 'failed':
      return problem(model, msg.message)
    case 'reply': {
      if (!model.busy || msg.id !== model.serial) return [model]
      const [next, ...commands] = complete({ ...model, busy: false }, msg.result)
      if (next.busy) return [next, ...commands]
      const ready = { ...next, target: undefined, pending: next.dialog ? undefined : next.pending }
      return ready.pending === undefined
        ? [ready, ...commands]
        : [ready, ...commands, { kind: 'debounce' }]
    }
    case 'stepBy':
    case 'dial': {
      if (!s || dialog) return [model]
      const pending =
        msg.type === 'dial'
          ? msg.value
          : (model.pending ?? model.target ?? s.config.hz) + msg.value * s.config.step
      return [{ ...model, pending }, { kind: 'debounce' }]
    }
    case 'tunePending':
      if (model.busy || dialog || model.pending === undefined || !s) return [model]
      if (model.pending === s.config.hz) return [{ ...model, pending: undefined }]
      return reduce(model, { type: 'hz', value: model.pending }, now)
  }
  if (model.busy) return [model]
  const m = model.pending === undefined ? model : { ...model, pending: undefined }
  if (msg.type === 'retry') return send(m, { kind: 'station', input: { op: 'status' } })
  if (!s) return [m]
  const r = s.config
  const write = (input: Write, notice?: string, then?: NextDialog): Transition =>
    send(m, { kind: 'station', input, notice, then })
  const plan = (config: Partial<Config>, destination?: Page): Transition =>
    send(m, { kind: 'plan', config, destination })
  const open = (kind: NextDialog): Transition => [{ ...m, dialog: { kind, config: r } }]
  const bank = (items: Snapshot['bank'], notice: string) =>
    write({ op: 'bank', bank: items, revision: s.revision }, notice)
  const entry = (id: string) => s.journal.find((e) => e.id === id)
  switch (msg.type) {
    case 'close':
      return [{ ...m, dialog: undefined }, render]
    case 'dialog':
      return open(msg.value)
    case 'accept':
      return dialog?.kind === 'handoff'
        ? send(m, { kind: 'apply', plan: dialog.plan, destination: dialog.destination })
        : [m]
    case 'import':
    case 'browse':
      return send(m, { kind: msg.type })
    case 'selectImports':
    case 'clearImports':
    case 'merge':
      return dialog?.kind === 'import' ? [m, { kind: msg.type }] : [m]
    case 'merged':
      return dialog?.kind === 'import'
        ? write({ op: 'bank', revision: dialog.revision, bank: msg.bank }, 'Bookmarks imported')
        : [m]
    case 'rescan':
      return write({ op: 'sources' }, undefined, 'sources')
    case 'inputs':
      return write(
        { op: 'inputs', ...msg.value },
        'Input settings saved',
        view.page === 1 ? undefined : 'sources'
      )
    case 'center':
      return write({ op: 'center', ...msg.value }, 'Map center saved')
    case 'source':
      return plan(
        msg.value === 'file' ? { source: 'file', hz: s.inputs.fileHz } : { source: msg.value }
      )
    case 'direct':
      return plan({ direct: !r.direct })
    case 'auto':
      return plan({ gain: r.gain === null ? 32 : null })
    case 'power':
      return s.running ? open('stop') : plan({})
    case 'stop':
      return write({ op: 'stop' }, 'Receiver released')
    case 'return':
      return plan(s.previous ?? listening(94900000, 'WFM'))
    case 'manual':
      return plan(listening(msg.value.hz, msg.value.mode))
    case 'adsb':
      return plan(task('adsb'))
    case 'hunt':
      return plan({ ...task('hunt'), bw: 800000, ...msg.value })
    case 'openBurst':
      return plan(listening(msg.value, 'NFM'))
    case 'plates':
    case 'instrument':
      return [{ ...m, view: { ...view, instrument: msg.type === 'instrument' } }, render]
    case 'saveLab':
      return [m, { kind: 'saveLab' }]
    case 'reference':
      return [
        m,
        { kind: 'reference' },
        { kind: 'notice', text: 'Reference saved. Averaging new samples.' },
        render
      ]
    case 'resetLab':
      return [m, { kind: 'resetLab' }, render]
    case 'openLab': {
      const p = projects[view.experiment]
      if (!p) return [m]
      return send(
        { ...m, view: { ...view, instrument: true } },
        { kind: 'plan', config: listening(p.hz, p.mode), destination: p.id === 5 ? 0 : 3 }
      )
    }
    case 'note': {
      if (dialog?.kind !== 'note') return [m]
      const { hz, mode } = dialog.config
      return send(
        { ...m, view: { ...view, entry: null } },
        {
          kind: 'station',
          input: { op: 'pin', hz, mode, ...msg.value },
          notice: 'Note saved to logbook'
        }
      )
    }
    case 'pin': {
      if (view.page === 1) {
        const f = activeFlight(s, view)
        if (!f) return [m]
        const detail = [
          f.hex,
          f.alt != null ? f.alt + ' ft' : '',
          f.speed != null ? f.speed + ' kt' : '',
          f.lat != null && f.lon != null ? f.lat.toFixed(4) + ', ' + f.lon.toFixed(4) : ''
        ]
          .filter(Boolean)
          .join(' · ')
        return write(
          { op: 'pin', hz: 1090000000, mode: 'ADSB', name: f.callsign?.trim() || f.hex, detail },
          'Track logged'
        )
      }
      const b = detections(s, view, now).selected
      if (!b) return [m]
      return write(
        {
          op: 'pin',
          name: 'Signal ' + mhz(b.hz),
          hz: b.hz,
          mode: 'NFM',
          detail:
            b.snr + ' dB SNR · ' + b.width + ' s' + (b.period ? ' · every ' + b.period + ' s' : '')
        },
        'Signal logged'
      )
    }
    case 'preview':
    case 'replay': {
      const item = entry(msg.value)
      if (!item) return [m]
      if (msg.type === 'preview') return send(m, { kind: 'preview', entry: item })
      const stopFile = s.running && r.source === 'file' && s.inputs.file !== item.file
      return [{ ...m, dialog: { kind: 'replay', entry: item, stopFile, revision: s.revision } }]
    }
    case 'applyReplay': {
      if (dialog?.kind !== 'replay' || !dialog.entry.file) return [m]
      if (s.revision !== dialog.revision)
        return problem(m, 'Station changed. Select this recording again.')
      return send(m, {
        kind: 'replay',
        entry: dialog.entry,
        stopFile: dialog.stopFile,
        changeInput: s.inputs.file !== dialog.entry.file || s.inputs.fileHz !== dialog.entry.hz
      })
    }
    case 'reveal':
      return send(m, { kind: 'reveal', id: msg.value })
    case 'recall': {
      const e = entry(msg.value)
      if (!e) return [m]
      if (e.mode === 'IQ') return [{ ...m, view: { ...view, page: 2 } }, render]
      if (e.mode !== 'ADSB') return plan(listening(e.hz, e.mode))
      const f = s.flights.find(
        (f) => f.callsign === e.name || f.hex === e.name || e.detail.includes(f.hex)
      )
      const next = { ...m, view: { ...view, page: 1 as const, flight: f?.hex ?? null } }
      return f
        ? [next, render]
        : [
            next,
            render,
            { kind: 'notice', text: 'This aircraft is no longer in the active track list' }
          ]
    }
    case 'mode':
      return plan({ mode: msg.value })
    case 'hz':
      return send({ ...m, target: msg.value }, { kind: 'plan', config: { hz: msg.value } })
    case 'bw':
    case 'gain':
    case 'squelch':
    case 'step':
      return plan({ [msg.type]: msg.value })
    case 'bookmark': {
      const p = s.bank[msg.value]
      return p ? plan(listening(p.hz, p.mode)) : [m]
    }
    case 'memory': {
      const p = msg.value
      return bank([p, ...s.bank.filter((q) => p.hz !== q.hz || p.mode !== q.mode)], 'Saved to memories')
    }
    case 'mem': {
      const p = selected(s)
      return p
        ? bank(
            s.bank.filter((q) => q !== p),
            'Removed from memories'
          )
        : open('memory')
    }
    case 'clip':
      return write({ op: 'clip' }, 'Audio saved to logbook')
    case 'record':
      return write(
        { op: 'record', kind: s.recording ? 'stop' : msg.value },
        s.recording ? 'Recording saved' : 'Recording started'
      )
    case 'listen':
      return s.running ? [m, { kind: 'listen' }, render] : plan({})
    case 'mute':
      return [m, { kind: 'mute' }, render]
    case 'volume':
    case 'rewind':
      return [m, { kind: msg.type, value: msg.value }, render]
    default: {
      const next = { ...m, dialog: undefined, view: update(view, msg) }
      if (view.page === 1 && !dialog) {
        if (msg.type === 'flight') return [next, { kind: 'analysis' }]
        if (
          msg.type === 'mapZoom' ||
          msg.type === 'mapRange' ||
          (msg.type === 'toggle' && msg.value === 'rings')
        )
          return [next, { kind: 'map' }]
      }
      return [next, render]
    }
  }
}
