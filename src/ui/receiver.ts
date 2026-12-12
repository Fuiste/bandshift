import type { View } from './model.ts'
import type { State } from '../domain.ts'
import type { Intent } from './messages.ts'
import type { monitor } from './audio.ts'
import type { Levels } from './spectrum.ts'
import {
  pages,
  modes,
  jobs,
  source,
  modelName,
  pageFor,
  fmt,
  mhz,
  selected,
  pad,
  hzUnit,
  display,
  span,
  clamp
} from './model.ts'

type Audio = ReturnType<typeof monitor>

export const esc = (value: unknown) =>
  String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
export const btn = (
  a: Intent['type'],
  v: number | string,
  body: string,
  title = '',
  css = '',
  disabled = false
) =>
  `<button type="button" class="${css}" data-a="${a}" data-v="${esc(v)}" ${title ? `aria-label="${esc(title)}" title="${esc(title)}"` : ''} ${disabled ? 'disabled' : ''}>${body}</button>`
export const dot = '<i class="dot"></i>'
export const unit = (n: string | number, u: string) =>
  `<strong>${n}</strong> <span class="unit">${u}</span>`
export const meta = (label: string, value: string | number) =>
  `<div class="meta"><small>${label}</small><b>${value}</b></div>`
export function range(
  field: 'phase' | 'slant' | 'gain' | 'threshold' | 'squelch',
  label: string,
  value: number,
  min: number,
  max: number,
  suffix: string,
  step = 1,
  disabled = false
) {
  return `<label class="range"><small>${label}</small><input data-field="${field}" type="range" min="${min}" max="${max}" step="${step}" value="${value}" aria-label="${label}"
    style="--level:${(100 * (value - min)) / (max - min)}%" ${disabled ? 'disabled' : ''}><output>${disabled ? '—' : value + ' ' + suffix}</output></label>`
}
function selectBox(field: 'step' | 'bw', label: string, values: number[], current: number) {
  const choices = [...new Set([...values, current])].sort((a, b) => a - b)
  return `<label class="option"><small>${label}</small><div><select aria-label="${label}" data-field="${field}">
    ${choices.map((hz) => `<option value="${hz}" ${hz === current ? 'selected' : ''}>${hzUnit(hz)}</option>`).join('')}
    </select>${icon('down', 15)}</div></label>`
}
export function header(view?: View) {
  const brand = `<div class="brand">${mark}Bandshift</div>`
  if (!view) return `<header>${brand}</header>`
  return `<header>${brand}
    <nav>${pages.map((page, i) => btn('page', i, icon(['scope', 'plane', 'hunt', 'lab', 'log'][i]!, 20) + page, page, i === view.page ? 'current' : '')).join('')}</nav>
    <div class="tools">${btn('dialog', 'command', icon('keys', 17) + '<span>Commands</span> <kbd>Ctrl K</kbd>', 'Command menu', 'cmd')}
    <div class="utc"><time></time> UTC</div>
    ${btn('dialog', 'sources', icon('config', 21), 'Station & sources', 'settings')}</div>
  </header>`
}
export function footer(s: State) {
  const d = source(s),
    r = s.config
  const status = s.running ? 'Stop' : 'Start'
  return `<footer>
    ${btn('power', '', icon(s.running ? 'stop' : 'play', 13, true) + status, s.running ? 'Stop receiver' : 'Start receiver', 'power')}
    <span>${icon('receiver', 15)} ${d?.id === 'demo' ? 'Simulation' : d?.id === 'file' ? 'File replay' : 'Local station'}</span>
    <span>${esc(d?.driver ?? 'No input')} · ${(d?.rate ?? 0) / 1e6} MS/s</span>
    ${s.error && s.running ? btn('dialog', 'sources', 'Check input', 'Inspect receiver warning', 'power') : ''}<span class="optional" id="drops">${s.drops} dropped</span>
    ${btn('page', pageFor(r.job), (s.recording ? dot + ' REC · ' : '') + jobs[r.job] + ' / ' + mhz(r.hz) + ' MHz ' + r.mode + icon('right', 14), 'View active receiver', 'now')}
    ${btn('dialog', 'shortcuts', '<kbd>?</kbd> Shortcuts', '', 'help')}</footer>`
}
const bandwidths = {
  WFM: [50000, 100000, 150000, 180000, 200000],
  NFM: [4000, 6250, 12500, 25000, 32000],
  AM: [2000, 5000, 6000, 9000, 10000, 12000, 20000, 32000],
  USB: [500, 1200, 2400, 2700, 3000, 6000, 12000],
  LSB: [500, 1200, 2400, 2700, 3000, 6000, 12000],
  CW: [100, 250, 500, 1000, 2000, 4000]
}
function side(s: State) {
  const d = source(s),
    r = s.config
  const gainSupported = d && d.id !== 'demo' && d.id !== 'file' && !r.direct
  const gainOff = !gainSupported || r.gain === null
  const path = r.direct ? 'Direct Q' : d?.id === 'file' ? 'Replay' : 'Tuner'
  const auto = btn(
    'auto',
    '',
    r.gain === null ? 'Auto' : 'Manual',
    'Toggle automatic gain',
    'gain-mode',
    !gainSupported
  )
  const device = `${mast()}<small>${dot} Source ${pad(d ? s.sources.indexOf(d) + 1 : 0)} &nbsp; / &nbsp; ${esc(d?.type ?? 'Missing')}</small>
    <strong><b>${esc(d?.name ?? 'Unavailable')}</b> ${icon('down', 18)}</strong><span>${esc(modelName(d))}</span>`
  return `<aside class="setup">
    ${btn('dialog', 'sources', device, 'Change input source', 'device')}
    <section class="front">
      <div class="section"><h2>${icon('config', 17)}Receiver</h2><small>${path} · ${(d?.rate ?? 0) / 1e6} MS/s</small></div>
      <div class="modes">${modes.map((m) => btn('mode', m, m, m, r.mode === m ? 'active' : '')).join('')}</div>
      <div class="options">${selectBox('bw', 'Bandwidth', r.mode === 'ADSB' || r.mode === 'IQ' ? [r.bw] : bandwidths[r.mode], r.bw)}${selectBox('step', 'Step', [10, 100, 1000, 5000, 10000, 12500, 25000, 50000, 100000, 200000], r.step)}</div>
      <div class="gain">${range('gain', 'RF gain', r.gain ?? 0, 0, 49.6, 'dB', 0.1, gainOff)}${auto}</div>
      ${range('squelch', 'Squelch', r.squelch, -128, 0, 'dB')}
    </section>
    <section class="memory"><div class="section"><h2>${icon('save', 17)}Memories <em>${pad(s.bank.length)}</em></h2>
    <div class="memory-tools">${btn('import', '', 'Import', 'Import SDR++ bookmarks')}${btn('dialog', 'memory', icon('plus', 18), 'Add frequency to memories')}</div></div>
    <div class="bank">${s.bank.map((p, i) => btn('bookmark', i, `<span>${esc(p.name)}</span><b>${fmt(p.hz, p.hz % 1000 ? 6 : 3)}</b><small>${p.mode}</small>`, p.name + ' · ' + hzUnit(p.hz), selected(s) === p ? 'tuned' : '')).join('')}</div></section>
  </aside>`
}
function panel(s: State) {
  const { hz, step } = s.config,
    v = fmt(hz, 6),
    device = source(s)
  return `<div class="paper panel">
    <section class="tune">
      <div class="station"><small>VFO A</small><b>${esc(selected(s)?.name || 'Manual tune')}</b>${btn('mem', '', icon('star', 16, !!selected(s)), selected(s) ? 'Remove from memories' : 'Save to memories')}</div>
      <div class="freqline">${btn('dialog', 'tune', `<span>${v.slice(0, -3)}<i>${v.slice(-3)}</i></span><b>MHz</b>`, 'Enter frequency (F)', 'frequency ' + (hz >= 1e8 ? 'long' : '') + (hz >= 1e9 ? ' longer' : ''))}
      <div class="nudge">${btn('stepBy', 1, icon('up', 19), 'Tune up')}${btn('stepBy', -1, icon('down', 19), 'Tune down')}</div></div>
    </section>
    <div class="dial" role="slider" tabindex="0" aria-label="Tuning dial" title="Drag, scroll or use arrow keys to tune" aria-valuenow="${hz}" aria-valuemin="${device?.min ?? 0}" aria-valuemax="${device?.max ?? hz}">${knob(hz, step)}</div>
    <section class="level" title="Peak FFT bin in the passband, or the nearest bin for narrow filters. Bin spacing ${Math.round((device?.rate ?? 0) / 2048)} Hz."><div class="read"><small>${icon('bars', 16, true)} Signal</small> <span>${unit('—', 'dBFS')}</span></div>
      <div class="led" style="--strength:0%"></div>
      <div class="scale">${['−100', '−80', '−60', '−40', '−20', '0'].map((n) => '<span>' + n + '</span>').join('')}</div>
      <div class="snr" title="Estimated from the median FFT bin">SNR <b id="snr">—</b> <span>Floor <b id="floor">—</b></span></div>
    </section>
  </div>`
}
export function meter(root: HTMLElement, levels: Levels | undefined) {
  const signal = root.querySelector('.read strong')
  if (!signal) return
  signal.textContent = String(display(levels?.peak))
  root
    .querySelector<HTMLElement>('.led')!
    .style.setProperty('--strength', clamp(100 + (levels?.peak ?? -100), 0, 100) + '%')
  root.querySelector('#snr')!.textContent = display(levels?.snr) + ' dB'
  root.querySelector('#floor')!.textContent = display(levels?.floor) + ' dBFS'
}
function scopeBar(s: State, v: View) {
  return `<div class="bar"><h2>${icon('scope', 21)} Spectrum</h2><small class="optional">FFT 2,048</small>
    <div class="spacer"></div>
    ${btn('toggle', 'peak', icon('peak', 16) + ' Peak hold', 'Toggle peak hold', v.peak ? 'on' : '')}
    ${btn('toggle', 'frozen', icon(v.frozen ? 'play' : 'pause', 14, true) + (v.frozen ? ' Resume' : ' Freeze'), 'Freeze plot only', v.frozen ? 'on' : '', !s.running)}
    <div class="zoom">${btn('zoom', -1, icon('minus', 15), 'Zoom out', '', !v.zoom)}<span>${hzUnit(span(s, v))}</span>${btn('zoom', 1, icon('plus', 15), 'Zoom in', '', v.zoom === 5)}</div>
    ${btn('toggle', 'full', icon(v.full ? 'collapse' : 'expand', 17), v.full ? 'Restore layout' : 'Expand spectrum')}
  </div>`
}
function transport(s: State, audio: Audio) {
  const playing = s.running && audio.playing && !audio.blocked
  const title = !s.running
    ? 'Start listening'
    : playing
      ? 'Pause listening (space)'
      : 'Resume listening (space)'
  return `<div class="transport">
    ${btn('listen', '', icon(playing ? 'pause' : 'play', 22, true), title, 'primary listen')}
    ${btn('mute', '', icon(audio.muted || !audio.volume ? 'silent' : 'sound', 22), 'Mute or unmute (M)')}
    <input aria-label="Volume" data-field="volume" value="${audio.volume}" type="range" style="--level:${audio.muted ? 0 : audio.volume}%">
    <div class="wave" title="Seek through the last minute of audio"><canvas id="audio"></canvas><input type="range" min="-60" max="0" value="${-audio.delay}" aria-label="Audio position in seconds" data-field="seek"></div>
    ${btn('rewind', 0, dot + '<span id="delay"></span>', 'Jump to live audio', 'edge', !s.running)}
    ${btn('clip', '', icon('clip', 18) + ' 30s', 'Save last 30 seconds', 'outlined', !s.running)}
    ${btn('record', '', s.recording ? icon('stop', 17, true) + '<span id="elapsed">00:00</span>' : icon('record', 18) + ' Rec', 'Start or stop an audio recording', 'outlined rec ' + (s.recording ? 'rolling' : ''), !s.running)}
  </div>`
}
export function receiver(s: State, v: View, audio: Audio) {
  const r = s.config
  if (r.job !== 'listen') {
    const target = s.previous?.hz
    return `<main class="idle"><section><small>${esc(source(s)?.name ?? r.source)}</small>
      <h1>${jobs[r.job]} ${s.running ? 'in progress' : 'stopped'}</h1><p>${s.error ? esc(s.error) : 'Receiver set to ' + mhz(r.hz) + ' MHz.'} ${target ? 'Restore ' + mhz(target) + ' MHz to return to listening.' : ''}</p>
      <div>${btn('page', pageFor(r.job), 'View ' + jobs[r.job], '', 'outlined')}${btn('return', '', icon('restore') + ' Restore receiver', '', 'primary')}</div></section></main>`
  }
  const standby = !s.running
    ? `<div class="standby"><div><small>${s.error ? 'Station error' : 'Receiver stopped'}</small>
    ${s.error ? '<p>' + esc(s.error) + '</p>' : ''}<div>
    ${btn('power', '', icon(s.running ? 'stop' : 'play', 17, true) + (s.running ? ' Release receiver' : ' Start receiver'), '', 'primary')}
    ${btn('dialog', 'sources', 'Select input', '', 'outlined')}</div></div></div>`
    : ''
  return `<main class="split ${v.full ? 'expanded' : ''}"><article class="rx">${panel(s)}${scopeBar(s, v)}
    <div class="scope"><canvas id="spectrum" aria-label="Spectrum and waterfall. Select to tune."></canvas><div class="cursor"></div>${standby}</div>
    ${transport(s, audio)}</article>${side(s)}</main>`
}
