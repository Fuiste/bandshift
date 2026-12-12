import type { Snapshot } from '../contract.ts'
import type { Dialog } from './messages.ts'
import type { Preview } from './memories.ts'
import { pages, modes, jobs, source, modelName, mhz, selected } from './model.ts'
import { btn, esc } from './receiver.ts'

const actions = (body: string) =>
  '<div class="actions">' + btn('close', '', 'Cancel', '', 'subtle') + body + '</div>'
const submit = (label: string) =>
  actions('<button class="primary" type="submit">' + label + '</button>')
const modal = (title: string, body: string) =>
  `<div class="section"><h2>${title}</h2>${btn('close', '', icon('close', 18), 'Close')}</div>${body}`
const form = (id: string, body: string, label: string) =>
  '<main><form id="' + id + '">' + body + submit(label) + '</form></main>'
const frequency = (hz: number, name = 'freq') =>
  `<label><small>Frequency / MHz</small><input name="${name}" type="number" min=".000001" max="4200" required step=".000001" value="${mhz(hz)}" autofocus></label>`
const text = (label: string, name: string, value: string, max: number, placeholder = '') =>
  `<label><small>${label}</small><input name="${name}" maxlength="${max}" value="${esc(value)}" placeholder="${esc(placeholder)}"></label>`

function importDialog(preview: Preview) {
  const reasons = new Map<string, number>()
  for (const entry of preview.skipped) reasons.set(entry.reason, (reasons.get(entry.reason) ?? 0) + 1)
  const skipped = Array.from(reasons, ([reason, count]) => count + ' ' + esc(reason)).join(' · ')
  const labels = { add: 'Add', replace: 'Rename', same: 'Saved' }
  const rows = preview.rows
    .map(
      ({ item, existing, kind }, i) => `
    <label>
      <input name="merge" type="checkbox" value="${i}" ${kind === 'same' ? 'disabled' : kind === 'add' ? 'checked' : ''}>
      <span><strong>${esc(item.name)}</strong><small>${mhz(item.hz)} MHz · ${esc(item.mode)}</small>
        ${kind === 'replace' ? '<small class="prior">From ' + esc(existing?.name) + '</small>' : ''}
      </span>
      <small>${labels[kind]}</small>
    </label>`
    )
    .join('')
  return modal(
    'Import SDR++ bookmarks',
    form(
      'import',
      `<p>New frequencies are selected. Check a rename to replace an existing label for the same frequency and mode.</p>
     ${skipped ? '<small>Skipped · ' + skipped + '</small>' : ''}
     <div class="merge-list">${rows || '<p>No compatible bookmarks found.</p>'}</div>
     <div class="merge-controls">${btn('selectImports', '', 'Select new')}${btn('clearImports', '', 'Clear selection')}</div>
     <small role="status" id="merge-count"></small>`,
      'Merge selected'
    )
  )
}
export function popup(s: Snapshot, dialog: Dialog): string {
  const r = s.config,
    d = source(s)
  const rawSource = r.source !== 'demo' && r.source !== 'file'
  switch (dialog.kind) {
    case 'import':
      return importDialog(dialog.preview)
    case 'handoff': {
      const { config: to, impacts } = dialog.plan
      const target = s.sources.find((src) => src.id === to.source)
      return modal(
        'Receiver handoff',
        `<main><small>${esc(d?.name ?? r.source)} / ${jobs[r.job]} · ${mhz(r.hz)} MHz</small>
        <h3>Switch to ${mhz(to.hz)} MHz?</h3><p>${esc(impacts.join(' '))}</p>
        <small>${esc(target?.name ?? to.source)} · ${jobs[to.job]} / ${to.mode} ${to.direct ? '· Direct Q' : ''}</small>
        ${actions(btn('accept', '', icon('swap', 17) + ' Switch receiver', '', 'primary'))}</main>`
      )
    }
    case 'stop':
      return modal(
        'Stop receiver',
        `<main><h3>Release ${esc(d?.name ?? r.source)}?</h3>
      <p>This stops ${jobs[r.job]} for all clients.${s.recording ? ' The current recording will end.' : ''}</p>${actions(btn('stop', '', 'Stop receiver', '', 'primary'))}</main>`
      )
    case 'iq':
      return modal(
        'Record raw I/Q',
        `<main><h3>${mhz(r.hz)} MHz</h3><p>Raw samples use about 288 MB per minute at 2.4 MS/s. The station continues recording when this window closes.</p>
      ${actions(btn('record', 'iq', 'Start I/Q recording', '', 'primary'))}</main>`
      )
    case 'sources':
      return modal(
        'Station / input sources',
        s.sources
          .map((src) =>
            btn(
              'source',
              src.id,
              `<span><strong>${esc(src.name)} · ${esc(modelName(src))}</strong>
        <small>${esc(src.type)} / ${esc(src.driver)} / ${src.rate / 1e6} MS/s${src.available ? '' : ' · unavailable'}</small></span>` +
                icon(src.id === r.source ? 'check' : 'right'),
              src.name,
              'item ' + (src.id === r.source ? 'selected' : ''),
              !src.available || (src.id === r.source && s.running)
            )
          )
          .join('') +
          (r.source.startsWith('rtl:')
            ? btn(
                'direct',
                '',
                'Direct Q sampling <kbd>' + (r.direct ? 'On' : 'Off') + '</kbd>',
                '',
                'item',
                r.hz < 24000000 || r.hz > 28800000
              )
            : '') +
          btn(
            'dialog',
            'inputs',
            'Configure network, SBS flights, SoapySDR or file ' + icon('right', 16),
            '',
            'item'
          ) +
          `<main><small>${esc(s.error ?? (s.running ? 'Active · ' + jobs[r.job] : 'Selecting an input starts the receiver'))}</small>
        <div class="actions">${btn('rescan', '', icon('restore', 15) + ' Rescan', '', 'outlined')}${btn('power', '', s.running ? 'Stop receiver' : 'Start receiver', '', 'primary')}</div></main>`
      )
    case 'inputs':
      return modal(
        'Input settings',
        form(
          'inputs',
          text(
            'Independent SBS flight feed · blank to disable',
            'sbs',
            s.inputs.sbs ?? '',
            255,
            '127.0.0.1:30003'
          ) +
            text('rtl_tcp · host:port', 'tcp', s.inputs.tcp, 255) +
            text('SoapySDR · device arguments', 'soapy', s.inputs.soapy, 512) +
            `<div class="chooser">${text('Raw I/Q · UC8, 2.4 MS/s', 'file', s.inputs.file, 2048)}${btn('browse', '', 'Browse', '', 'outlined')}</div>` +
            frequency(s.inputs.fileHz, 'fileHz'),
          'Save inputs'
        )
      )
    case 'preview':
      return modal(
        'Audio playback',
        `<main>
      <small>${esc(dialog.entry.time)} UTC · ${esc(dialog.entry.mode)}</small><h3>${esc(dialog.entry.name)}</h3>
      <audio controls autoplay aria-label="Recording preview"></audio>
      <p>First 60 seconds or the full recording if shorter. The live receiver is muted in this window until you close playback.</p>
      <div class="actions">${btn('close', '', 'Close playback', '', 'primary')}</div></main>`
      )
    case 'replay':
      return modal(
        'Replay I/Q recording',
        `<main>
      <small>${esc(dialog.entry.time)} UTC · ${esc(dialog.entry.mode)}</small><h3>${esc(dialog.entry.name)}</h3>
      <p>${dialog.stopFile ? 'This stops the current file and finishes any recording. ' : ''}Set this capture as the station’s file input and play it once at the original sample rate. Input settings are saved even if you cancel the subsequent handoff.</p>
      ${actions(btn('applyReplay', '', icon('play', 16, true) + (dialog.stopFile ? ' Stop and replay' : ' Use recording'), '', 'primary'))}</main>`
      )
    case 'note':
      return modal(
        'Add listening note',
        form(
          'note',
          `<p>${mhz(r.hz)} MHz · ${r.mode}</p>
       <label><small>Station or label</small><input name="name" required maxlength="128" value="${esc(selected(s)?.name ?? mhz(r.hz) + ' MHz')}" autofocus></label>
       <label><small>Observation</small><textarea name="detail" required maxlength="512" rows="5" placeholder="Signal, station ID, antenna or other notes"></textarea></label>`,
          'Save note'
        )
      )
    case 'center':
      return modal(
        'Map center',
        form(
          'center',
          `<label><small>Latitude / ° north</small><input name="lat" type="number" step="any" min="-85" max="85" value="${s.center.lat}" required autofocus></label>
       <label><small>Longitude / ° east</small><input name="lon" type="number" step="any" min="-180" max="180" value="${s.center.lon}" required></label>
       <small>Use negative coordinates west of Greenwich. The offline map covers Puget Sound. Other locations use a range plot.</small>`,
          'Set center'
        )
      )
    case 'huntRange':
      return modal(
        'Signal hunt',
        form(
          'huntRange',
          frequency(r.job === 'hunt' ? r.hz : 433920000) +
            `<label><small>Span / kHz</small><input name="span" type="number" min="1" max="2400" step="1" required value="${r.job === 'hunt' ? r.bw / 1000 : 800}"></label>`,
          'Start hunt'
        )
      )
    case 'command':
      return modal(
        'Commands',
        pages
          .map((page, i) =>
            btn('page', i, `<strong>${page}</strong><kbd>${i + 1}</kbd>`, 'Open ' + page, 'item')
          )
          .join('') +
          btn('dialog', 'tune', 'Tune frequency <kbd>F</kbd>', '', 'item') +
          btn('dialog', 'sources', 'Select input source ' + icon('right', 16), '', 'item') +
          btn('dialog', 'note', 'Add listening note <kbd>L</kbd>', '', 'item', r.job !== 'listen') +
          btn('import', '', 'Import SDR++ bookmarks ' + icon('right', 16), '', 'item') +
          btn('dialog', 'center', 'Set map center ' + icon('right', 16), '', 'item') +
          (s.recording
            ? btn('record', '', 'Stop ' + s.recording.kind + ' recording', '', 'item')
            : btn(
                'dialog',
                'iq',
                'Record raw I/Q',
                rawSource ? '' : 'Raw I/Q recording requires a live radio',
                'item',
                !s.running || !rawSource
              )) +
          btn('dialog', 'shortcuts', 'Keyboard shortcuts <kbd>?</kbd>', '', 'item')
      )
    case 'shortcuts':
      return modal(
        'Keyboard shortcuts',
        [
          ['Change workspace', '1 – 5'],
          ['Command menu', 'Ctrl K'],
          ['Tune frequency', 'F'],
          ['Tune one step', '← →'],
          ['Pause audio', 'Space'],
          ['Mute', 'M'],
          ['Freeze display', 'P'],
          ['Toggle recording', 'R'],
          ['Add listening note', 'L'],
          ['Close or unexpand', 'Esc']
        ]
          .map(([label, key]) => `<div class="item">${label} <kbd>${key}</kbd></div>`)
          .join('')
      )
    case 'memory':
    case 'tune': {
      const memory = dialog.kind === 'memory'
      return modal(
        memory ? 'Add memory' : 'Tune frequency',
        form(
          dialog.kind,
          (memory
            ? '<label><small>Label</small><input name="tag" required maxlength="64" pattern=".*[^ ].*" placeholder="Station name" autofocus></label>'
            : '') +
            frequency(r.hz) +
            `<label><small>Mode</small><select name="mode">${modes.map((m) => `<option${r.mode === m ? ' selected' : ''}>${m}</option>`).join('')}</select></label>`,
          memory ? 'Save memory' : 'Tune'
        )
      )
    }
    case 'error':
      return modal(
        'Station response',
        `<main><p>${esc(dialog.message)}</p>${actions(btn('dialog', 'sources', 'View sources', '', 'primary'))}</main>`
      )
  }
}
