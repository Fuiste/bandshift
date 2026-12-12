import type { Snapshot } from '../contract.ts'
import type { Config } from '../domain.ts'
import type { View } from './model.ts'
import type { fieldDesk } from './field.ts'
import { activeEntry, mhz, pad, display } from './model.ts'
import { btn, meta, esc } from './receiver.ts'
import { projects } from './projects.ts'

const ais = (r: Config) => r.mode === 'NFM' && [161975000, 162000000, 162025000].includes(r.hz)
function vesselList(vessels: Snapshot['vessels'], now: number) {
  const items = vessels
    .map((v) => {
      const location =
        v.lat != null && v.lon != null ? v.lat.toFixed(4) + ', ' + v.lon.toFixed(4) : 'No position'
      return `<li><strong>${esc(v.name || v.mmsi)}</strong><small>${esc(v.mmsi)} · ${Math.max(0, Math.round((now - v.seen) / 1000))}s</small>
      <div>${location}</div><div>${display(v.speed)} kt · COG ${display(v.track)}° · HDG ${display(v.heading)}°</div></li>`
    })
    .join('')
  return `<h2>${icon('radio')} Vessels <em>${pad(vessels.length)}</em></h2>
    ${items ? '<ul class="vessels">' + items + '</ul>' : '<p class="fine">Waiting for valid AIS reports on both marine channels.</p>'}`
}
function sensorList(sensors: Snapshot['sensors'], now: number) {
  const items = sensors
    .map(
      (v) => `<li><strong>${esc(v.id)} · ${display(v.celsius)} °C</strong>
    <small>${esc(v.protocol)} · ${Math.max(0, Math.round((now - v.seen) / 1000))}s</small>
    <div>${v.humidity != null ? display(v.humidity) + '% RH' : 'No humidity reading'}</div></li>`
    )
    .join('')
  return `<h2>${icon('radio')} Sensors <em>${pad(sensors.length)}</em></h2>
    ${items ? '<ul class="vessels">' + items + '</ul>' : '<p class="fine">Waiting for an AcuRite 00592TXR report on 433.92 MHz.</p>'}`
}
const notes = [
  '',
  'A 1,500 Hz audio tone is black and 2,300 Hz is white. Adjust phase to align the page edge, then slant to straighten vertical lines. Export keeps up to 20 minutes.',
  'The trace follows the strongest bin within 15 kHz of the receiver, at least 8 dB above the local median. A drift alone cannot identify a satellite.',
  '',
  'Collect an off-source average and set it as the reference. Point at the target without changing the gain. The plot shows the power ratio in dB. A spectral peak alone cannot confirm hydrogen.',
  ''
]
export function laboratory(s: Snapshot, v: View, now: number, desk: ReturnType<typeof fieldDesk>) {
  const p = projects[v.experiment] ?? projects[0]!
  const matched =
    s.running && (p.id === 0 ? ais(s.config) : s.config.hz === p.hz && s.config.mode === p.mode)
  const instrument = matched && desk.active && v.instrument
  const tools =
    matched && p.id === 0
      ? vesselList(s.vessels ?? [], now)
      : matched && p.id === 3
        ? sensorList(s.sensors ?? [], now)
        : ''
  const action = matched
    ? btn('page', 0, icon('scope') + ' View receiver', '', 'primary')
    : btn(
        'openLab',
        '',
        icon('scope', 19) +
          [
            ' Monitor AIS',
            ' Receive fax',
            ' Trace carrier',
            ' Monitor sensors',
            ' Integrate spectrum',
            ' Try frequency'
          ][p.id],
        '',
        'primary'
      )
  const deck = `<article class="workspace"><div class="bar"><h2>${icon('lab', 20)} Radio lab</h2><small>06 field experiments</small></div>
    <div class="deck">${projects.map((q) => btn('experiment', q.id, `<small>Fig. ${pad(q.id + 1)} <b>${q.code}</b></small>${plate(q.id)}<h3>${q.name}</h3><p>${q.goal}</p>`, q.name, 'tile ' + (p.id === q.id ? 'chosen' : ''))).join('')}</div></article>`
  return `<main class="split lab">${instrument ? desk.panel() : deck}
    <aside class="info"><div class="paper ident"><small>Experiment &nbsp;/&nbsp; ${pad(p.id + 1)}</small><h1>${p.code}</h1><span>${p.name}</span></div>
    <section>${tools ? '<div id="reports">' + tools + '</div>' : ''}<h2>Field notes</h2><p>${p.steps}</p>
    ${meta('Starting point', mhz(p.hz) + ' MHz')}${meta('Antenna', p.antenna)}${meta('Result', p.result)}
    ${instrument ? '<p class="fine">' + notes[p.id] + '</p>' : ''}
    ${matched && desk.active && !instrument ? btn('instrument', '', icon('scope') + ' Open instrument', '', 'outlined') : ''}
    ${action}
  </section></aside></main>`
}
export function logbook(s: Snapshot, v: View) {
  const e = activeEntry(s, v)
  const rows = s.journal
    .map((a) =>
      btn(
        'entry',
        a.id,
        `<span>${esc(a.time)}</span><strong>${esc(a.name)}</strong><span>${esc(a.kind)}</span><b>${mhz(a.hz)}</b><span>${esc(a.detail)}</span>`,
        a.name,
        'item columns ' + (a === e ? 'selected' : '')
      )
    )
    .join('')
  const action =
    e && (e.mode === 'ADSB' ? 'View on map' : e.mode !== 'IQ' ? 'Tune receiver' : 'View signal hunt')
  const details = e
    ? `<div class="paper ident"><small>${esc(e.kind)} &nbsp;/&nbsp; ${esc(e.time)} UTC</small><h1>${mhz(e.hz)} <em>MHz</em></h1><span>${esc(e.name)}</span></div>
    <section>${meta('Mode', esc(e.mode))}${meta('Details', esc(e.detail))}
    ${e.file && e.kind === 'Audio' ? btn('preview', e.id, icon('play', 16, true) + ' Play audio', '', 'outlined') : ''}
    ${e.file && e.kind === 'I/Q' ? btn('replay', e.id, icon('play', 16, true) + ' Replay I/Q', '', 'outlined') : ''}
    ${e.file ? btn('reveal', e.id, icon('arrow') + ' Show recording in folder', '', 'outlined') : ''}
    ${btn('recall', e.id, icon('arrow') + action, '', 'primary')}</section>`
    : '<div class="paper ident"><small>Station history</small><h1>Logbook</h1></div><section><p>Add a listening note, save a recording, pin a track or mark a signal to keep it here.</p></section>'
  return `<main class="split log"><article class="workspace"><div class="bar"><h2>${icon('log', 20)} Logbook</h2><small>${pad(s.journal.length)} entries</small><div class="spacer"></div><small class="optional">Station · UTC</small>${btn('dialog', 'note', icon('plus', 16) + ' Add note', 'Add listening note', 'outlined', s.config.job !== 'listen')}</div>
    <section class="entries"><div class="columns"><span>Time</span><span>Name</span><span>Type</span><span>MHz</span><span>Details</span></div>${rows}</section></article>
    <aside class="info">${details}</aside></main>`
}

export function refreshReports(s: Snapshot, v: View, now: number) {
  const list = document.querySelector('#reports')
  if (!list) return
  const scroll = list.querySelector('.vessels')?.scrollTop
  list.innerHTML =
    v.experiment === 0 ? vesselList(s.vessels ?? [], now) : sensorList(s.sensors ?? [], now)
  const scroller = list.querySelector('.vessels')
  if (scroll && scroller) scroller.scrollTop = scroll
}
