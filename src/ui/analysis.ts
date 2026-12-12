import type { State, Flight } from '../domain.ts'
import type { Snapshot } from '../contract.ts'
import type { View } from './model.ts'
import {
  regionalZoom,
  rangeTitle,
  activeFlight,
  detections,
  jobs,
  mhz,
  fmt,
  clamp,
  comma,
  display,
  pad
} from './model.ts'
import { btn, dot, esc, meta, range, unit } from './receiver.ts'
import { frameCanvas, line, orange, ivory, steel } from './spectrum.ts'

export type Tracks = ReturnType<typeof flightHistory>
type Job = 'adsb' | 'hunt'
type Point = [number, number]

const jet =
  'M0 -16 Q2 -16 2 -10 L2 -5 13 3 13 6 2 2 1.5 10 6 13 6 15 0 13 -6 15 -6 13 -1.5 10 -2 2 -13 6 -13 3 -2 -5 -2 -10 Q-2 -16 0 -16'
const ident = (f: Flight) => f.callsign?.trim() || f.hex
const age = (t: number, now: number) => Math.max(0, Math.round((now - t) / 1000))
const located = (f: Flight) => Number.isFinite(f.lat) && Number.isFinite(f.lon)
const deg = (n: number | undefined) => (n != null && Number.isFinite(n) ? Math.round(n) + '°' : '—')
const stamp = (s: Snapshot, job: Job) => {
  const active = s.running && s.config.job === job
  if (job === 'adsb' && s.inputs.sbs) {
    const online = s.feed === 'connected'
    return `<small class="stamp">${online ? dot : ''} SBS ${esc(s.feed ?? 'offline')}${active && s.config.source !== 'demo' ? ' + local' : ''}</small>`
  }
  const status = !active
    ? 'Standby'
    : s.config.source === 'demo'
      ? 'Simulation'
      : s.config.source === 'file'
        ? 'File replay'
        : 'Active'
  return `<small class="stamp">${active ? dot : ''} ${status}</small>`
}
function control(s: Snapshot, job: Job) {
  if (s.running && s.config.job === job) {
    if (s.previous)
      return btn(
        'return',
        '',
        icon('restore', 16) + ' Restore ' + mhz(s.previous.hz) + ' MHz',
        'Stop task and restore receiver',
        'outlined'
      )
    return btn('power', '', icon('stop', 14, true) + ' Stop ' + jobs[job], '', 'outlined')
  }
  if (job === 'adsb' && s.inputs.sbs && s.config.source === 'demo')
    return btn(
      'dialog',
      'inputs',
      icon('config', 16) + ' Flight feed',
      'Configure independent SBS feed',
      'outlined'
    )
  return btn(
    job,
    '',
    icon('play', 14, true) + (job === 'adsb' ? 'Start ADS-B' : 'Start hunt'),
    '',
    'primary'
  )
}
function spark(points: Point[], start: number, end: number, pulse = false) {
  if (!points.length) return '<p class="empty">Waiting for samples</p>'
  const values = points.map((p) => p[1])
  const low = pulse ? 0 : Math.min(...values) - 100
  const high = Math.max(...values) + (pulse ? 0 : 100)
  const xy: Point[] = points.map(([t, n]) => [
    ((t - start) * 300) / (end - start),
    56 - ((n - low) * 52) / (high - low || 1)
  ])
  const d = xy
    .map(([x, y], i) =>
      pulse ? `M${x} 56 V${y}` : (i === 0 || x - xy[i - 1]![0] > 14 ? 'M' : 'L') + x + ' ' + y
    )
    .join(' ')
  return `<svg viewBox="0 0 300 60" preserveAspectRatio="none"><path fill="none" stroke="#ff723f" stroke-width="1.7" d="${d}"/>
    <circle cx="${xy.at(-1)![0]}" cy="${xy.at(-1)![1]}" r="2.5" fill="#ff723f"/></svg>`
}

// Append only new station observations. Never turn repeated status polls into extra fixes.
export function flightHistory() {
  const byId = new Map<string, Flight[]>()
  return {
    reset: () => byId.clear(),
    update(flights: readonly Flight[], now: number) {
      const present = new Set(flights.map((f) => f.hex))
      for (const id of byId.keys()) if (!present.has(id)) byId.delete(id)
      for (const f of flights) {
        const items = byId.get(f.hex) ?? []
        if (f.seen > (items.at(-1)?.seen ?? 0)) items.push(f)
        while (items.length && (items.length > 360 || items[0]!.seen < now - 300000)) items.shift()
        byId.set(f.hex, items)
      }
    },
    get: (hex: string) => byId.get(hex) ?? []
  }
}

function contact(f: Flight, selected: boolean) {
  const track = f.track ?? 0
  const shape = Number.isFinite(f.track)
    ? `<path fill="currentColor" d="${jet}"/>`
    : '<circle fill="none" stroke-width="2" stroke="currentColor" r="7"/>'
  const label = selected
    ? `<br>${f.alt != null ? Math.round(f.alt / 100) : '—'} ${(f.roc ?? 0) < 0 ? '↘' : (f.roc ?? 0) > 0 ? '↗' : '—'} ${display(f.speed)}`
    : ''
  return btn(
    'flight',
    f.hex,
    `<svg style="--track:${track}deg" viewBox="-18 -18 36 36">${shape}</svg><span>${esc(ident(f))}${label}</span>`,
    'Inspect ' + ident(f),
    'contact ' + (selected ? 'tracked' : '')
  )
}
function flightFacts(f: Flight, trail: readonly Flight[], now: number) {
  const points: Point[] = []
  for (const p of trail) if (p.alt != null) points.push([p.seen, p.alt])
  return `<div class="paper ident"><div class="section"><small>Mode S &nbsp;/&nbsp; ${esc(f.hex)}</small>${btn('pin', '', icon('pin', 17), 'Log track')}</div>
    <h1>${esc(ident(f))}</h1><span>${f.origin === 'sbs' ? 'SBS' : 'Local'} · ${located(f) ? 'Fix' : 'No fix'} · ${age(f.seen, now)}s ago</span>
    <svg aria-hidden="true" class="jet" viewBox="-18 -18 36 36"><path d="${jet}"/><path d="M0-14V14M-12 4L0-2 12 4M-5 14L0 12 5 14" fill="none" stroke="#eeeade" stroke-width=".25"/><path d="M-7-2h2v5h-2zm12 0h2v5H5z"/></svg>
  </div>
  <section class="telemetry"><div class="facts">${meta('Altitude', unit(comma(f.alt), 'ft'))}${meta('Speed', unit(display(f.speed), 'kt'))}${meta('Track', deg(f.track))}${meta('Vertical', unit(((f.roc ?? 0) > 0 ? '+' : '') + display(f.roc), 'ft/min'))}</div>
  <div class="profile"><small>Altitude / 5 min</small>${spark(points, now - 300000, now)}</div></section>`
}
const empty = (title: string, caption: string, text: string) =>
  `<div class="paper ident"><small>${caption}</small><h1>${title}</h1></div><section class="telemetry empty">${text}</section>`
const soundArea = (lat: number, lon: number) =>
  Math.abs(lat - 47.57) < 0.71 && Math.abs(lon + 122.38) < 0.74
function flightRow(a: Flight, selected: boolean) {
  return btn(
    'flight',
    a.hex,
    `<span style="transform:rotate(${a.track ?? 0}deg)">${Number.isFinite(a.track) ? icon('plane', 16, true) : '○'}</span><strong>${esc(ident(a))}</strong><b>${comma(a.alt)}</b><b>${display(a.speed)}</b>`,
    'Select ' + ident(a),
    'item ' + (selected ? 'selected' : '')
  )
}
export function airspace(s: Snapshot, v: View, tracks: Tracks, now: number, traffic = s.flights) {
  const f = activeFlight(s, v),
    active = s.running && s.config.job === 'adsb'
  const { lat, lon } = s.center
  const local = soundArea(lat, lon)
  const fit = v.mapZoom === regionalZoom
  const intro = s.inputs.sbs
    ? empty(
        s.feed === 'connected' ? 'Listening' : (s.feed ?? 'offline'),
        'Independent SBS feed',
        s.feed === 'connected'
          ? 'Waiting for the first aircraft report. This feed works alongside your receiver.'
          : 'Check the SBS host and port in source settings. The station will retry without retuning your radio.'
      )
    : empty(
        active ? 'Listening' : 'Standby',
        'Mode S / 1090 MHz',
        active
          ? 'Waiting for a valid aircraft report. Position fixes can take longer than identification.'
          : 'Start ADS-B to decode aircraft. Opening this map leaves the active receiver unchanged.'
      )
  const items = traffic.map((a) => flightRow(a, a === f)).join('')
  return `<main class="split flight"><article class="workspace">
    <div class="bar"><h2>${icon('plane', 20)}Airspace</h2>${stamp(s, 'adsb')}<div class="spacer"></div>${s.inputs.sbs && s.config.source !== 'demo' ? btn('dialog', 'inputs', icon('config', 16), 'Configure independent SBS feed', 'outlined') : '<small class="optional">1090 MHz</small>'}${control(s, 'adsb')}</div>
    <div class="map"><img class="terrain" decoding="async" src="./puget.webp" width="1000" height="1400" draggable="false" alt=""><canvas id="sound"></canvas>${traffic
      .filter(located)
      .map((a) => contact(a, a === f))
      .join('')}
      <div class="maptools">${btn('mapZoom', 2, icon('plus'), 'Zoom in', '', v.mapZoom >= 4)}${btn('mapZoom', 0.5, icon('minus'), 'Zoom out', '', v.mapZoom <= regionalZoom)}${btn('toggle', 'rings', icon('hunt'), 'Range rings', v.rings ? 'on' : '')}${btn('dialog', 'center', icon('config'), 'Set map center')}</div>
      <button type="button" data-a="mapRange" class="rangeFit ${fit ? 'on' : ''}" title="${rangeTitle(v.mapZoom)}" aria-pressed="${fit}">${icon('hunt', 16)} 200 NM</button>
      <div class="bearing">N<i></i></div>
      <button type="button" data-a="dialog" data-v="center" class="region" title="Set map center">${local ? '<span class="localName">Puget Sound / WA</span>' : ''}<span class="wideName">Offline chart</span><small>${lat.toFixed(3)}, ${lon.toFixed(3)}</small></button>
    </div></article><aside class="inspector">
    ${f ? flightFacts(f, tracks.get(f.hex), now) : intro}
    <div class="section"><h2>${icon('plane', 17)}Aircraft <em>${s.flights.length}</em></h2><small>ft &nbsp; / &nbsp; kt</small></div>
    <div class="list">${items}</div></aside></main>`
}

function huntRange(s: State) {
  const { hz, bw } = s.config.job === 'hunt' ? s.config : { hz: 433920000, bw: 800000 }
  return { low: hz - bw / 2, high: hz + bw / 2, bw }
}
export function closest(s: State, v: View, now: number, width: number, x: number) {
  const { low, bw } = huntRange(s)
  const hz = low + (bw * (x - 58)) / (width - 72)
  return detections(s, v, now).all.reduce<ReturnType<typeof detections>['all'][number] | null>(
    (best, b) => (!best || Math.abs(b.hz - hz) < Math.abs(best.hz - hz) ? b : best),
    null
  )
}
export function hunter(s: Snapshot, v: View, now: number) {
  const { all, selected: b } = detections(s, v, now)
  const { low, high } = huntRange(s)
  const active = s.config.job === 'hunt' && s.running
  const intro = empty(
    active ? 'Watching' : 'Standby',
    'Signal hunt',
    active
      ? 'No events above this threshold in the last 90 seconds. Lower the minimum SNR to include weaker signals.'
      : 'Start a hunt to compare activity by frequency and time. A burst pattern alone cannot identify a transmitter.'
  )
  const info = b
    ? `<div class="paper ident"><div class="section"><small>Signal &nbsp;/&nbsp; ${pad(all.indexOf(b) + 1)}</small>${btn('pin', '', icon('pin', 17), 'Log signal')}</div>
    <h1>${mhz(b.hz)} <em>MHz</em></h1><span>${b.events.length} observed · ${age(b.at, now)}s ago</span></div>
    <section class="telemetry"><div class="facts">${meta('SNR', unit(display(b.snr), 'dB'))}${meta('Duration', unit(+b.width.toFixed(3), 's'))}${meta('Interval', unit(b.period ? +b.period.toFixed(2) : '—', 's'))}</div>
    <div class="profile"><small>Pulse train</small>${spark(
      b.events.map((e) => [e.at, e.snr]),
      now - 90000,
      now,
      true
    )}</div>
    ${btn('openBurst', b.hz, icon('scope') + ' Tune receiver', '', 'outlined')}</section>`
    : intro
  return `<main class="split hunter"><article class="workspace">
    <div class="bar"><h2>${icon('hunt', 19)} Signal hunt</h2>${stamp(s, 'hunt')}<div class="spacer"></div>
    ${btn('dialog', 'huntRange', fmt(low) + ' – ' + fmt(high) + ' MHz ' + icon('config', 15), 'Set hunt range')}${control(s, 'hunt')}</div>
    <section class="chart"><canvas id="raster" aria-label="Burst activity by time and frequency"></canvas></section>
    <div class="filter">${range('threshold', 'Min. SNR', v.threshold, 0, 50, 'dB')}<small>${all.length} signals / 90 s</small></div>
  </article><aside class="inspector">${info}
    <div class="section"><h2>${icon('bars', 15, true)} Detected <em>${pad(all.length)}</em></h2><small>MHz / SNR</small></div>
    <div class="list">${all.map((a, i) => btn('burst', a.hz, `<small>${pad(i + 1)}</small><strong>${mhz(a.hz)}</strong><i style="--pct:${clamp(a.snr * 2.45, 0, 100)}%"></i><b>${display(a.snr)} dB</b>`, 'Inspect ' + mhz(a.hz), 'item ' + (b === a ? 'selected' : ''))).join('')}</div>
  </aside></main>`
}
export function burstChart(el: HTMLCanvasElement, s: State, v: View, now: number) {
  const { low, bw } = huntRange(s)
  const [c, w, h] = frameCanvas(el),
    side = 58,
    bottom = 35,
    top = 48,
    dx = (w - side - 14) / bw,
    dy = (h - bottom - top) / 90
  c.fillStyle = '#10171e'
  c.fillRect(0, 0, w, h)
  c.textAlign = 'center'
  c.font = '11px Code'
  c.fillStyle = steel
  const ticks = w < 760 ? 6 : 8
  for (let i = 0; i < ticks; i++) {
    const x = side + (dx * i * bw) / ticks
    line(c, x, top, x, h - bottom, '#32414d')
    c.fillText(fmt(low + (i * bw) / ticks, bw < 10000 ? 6 : 3), x, h - 14)
  }
  c.textAlign = 'right'
  c.fillText('MHz', w - 14, h - 14)
  for (let i = 0; i <= 9; i++) {
    const y = top + i * 10 * dy
    line(c, side, y, w - 14, y, '#33414c')
    c.fillText(i ? '−' + i * 10 + 's' : 'now', 44, y + 3)
  }
  const { all, selected } = detections(s, v, now)
  let previous = -100
  all.forEach((b, i) => {
    const x = side + dx * (b.hz - low),
      active = b === selected
    if (active) {
      c.fillStyle = '#ff632912'
      c.fillRect(x - 8, top, 16, 90 * dy)
      for (const X of [x - 8, x + 8]) line(c, X, top, X, h - bottom, '#ff632999')
    }
    if (
      active ||
      !selected ||
      (x - previous > 38 && Math.abs(x - (side + dx * (selected.hz - low))) > 38)
    ) {
      c.textAlign = 'center'
      c.fillStyle = active ? orange : '#455866'
      c.fillRect(x - 17, 13, 34, 24)
      c.fillStyle = active ? '#10171e' : ivory
      c.fillText(pad(i + 1), x, 29)
      previous = x
    }
    for (const e of b.events) {
      const y = top + clamp((now - e.at) / 1000 - e.width, 0, 90) * dy
      c.fillStyle = active ? orange : ivory
      c.globalAlpha = clamp(e.snr / 35, 0.35, 1)
      c.fillRect(
        x - 6,
        y,
        12,
        Math.max(1, Math.min(h - bottom - y, e.width * dy, top + ((now - e.at) * dy) / 1000 - y))
      )
    }
    c.globalAlpha = 1
  })
}

// The station can reorder contacts on each observation. Keep existing targets
// in place, including during pointerdown. New contacts append and expired ones leave.
function reconcileButtons(container: Element, desired: Element, selector: string) {
  const current = new Map(
    [...container.querySelectorAll<HTMLButtonElement>(selector)].map((node) => [node.dataset.v, node])
  )
  for (const fresh of desired.querySelectorAll<HTMLButtonElement>(selector)) {
    const button = current.get(fresh.dataset.v)
    if (!button) {
      container.append(fresh)
      continue
    }
    current.delete(fresh.dataset.v)
    for (const attr of ['aria-label', 'title', 'class']) {
      const value = fresh.getAttribute(attr)
      if (value !== null && button.getAttribute(attr) !== value) button.setAttribute(attr, value)
    }
    if (!button.isEqualNode(fresh)) {
      for (let i = 0; i < fresh.children.length; i++) {
        const before = button.children[i],
          after = fresh.children[i]!
        if (before?.isEqualNode(after)) continue
        if (before && before.tagName === after.tagName) {
          if (before instanceof HTMLElement && after instanceof HTMLElement)
            before.style.cssText = after.style.cssText
          if (before.innerHTML !== after.innerHTML) before.innerHTML = after.innerHTML
        } else if (before) before.replaceWith(after.cloneNode(true))
        else button.append(after.cloneNode(true))
      }
    }
  }
  for (const obsolete of current.values()) obsolete.remove()
}

// A contact can gain or lose a fix independently of its list row. Keep both
// buttons stable across changes in position and sort order.
function refreshTraffic(root: HTMLElement, flights: readonly Flight[], selected: Flight | undefined) {
  const rows = root.querySelector('.list')!,
    map = root.querySelector('.map')!
  const indexed = (box: Element, selector: string) =>
    new Map(Array.from(box.querySelectorAll<HTMLButtonElement>(selector), (b) => [b.dataset.v, b]))
  const buttons = indexed(rows, '.item'),
    contacts = indexed(map, '.contact')
  const setText = (el: Element, text: string) => {
    if (el.textContent !== text) el.textContent = text
  }
  for (const f of flights) {
    const current = f === selected
    const row = buttons.get(f.hex)
    if (!row) rows.insertAdjacentHTML('beforeend', flightRow(f, current))
    else {
      buttons.delete(f.hex)
      row.classList.toggle('selected', current)
      const [direction, call, alt, speed] = row.children
      if (!(direction instanceof HTMLElement) || !call || !alt || !speed) continue
      if (call.textContent !== ident(f)) {
        call.textContent = ident(f)
        row.setAttribute('aria-label', (row.title = 'Select ' + ident(f)))
      }
      if (!!direction.firstElementChild !== Number.isFinite(f.track))
        direction.innerHTML = Number.isFinite(f.track) ? icon('plane', 16, true) : '○'
      direction.style.transform = 'rotate(' + (f.track ?? 0) + 'deg)'
      setText(alt, String(comma(f.alt)))
      setText(speed, String(display(f.speed)))
    }
    if (!located(f)) continue
    const target = contacts.get(f.hex)
    if (!target) map.insertAdjacentHTML('beforeend', contact(f, current))
    else {
      contacts.delete(f.hex)
      const tracked = target.classList.contains('tracked')
      const shape = target.firstElementChild
      if (!(shape instanceof SVGElement)) continue
      if (
        current ||
        tracked ||
        target.title !== 'Inspect ' + ident(f) ||
        (shape.firstElementChild?.localName === 'path') !== Number.isFinite(f.track)
      ) {
        const tmpl = document.createElement('template')
        tmpl.innerHTML = contact(f, current)
        const fresh = tmpl.content.querySelector('button')!
        target.classList.toggle('tracked', current)
        target.setAttribute('aria-label', (target.title = fresh.title))
        if (!target.lastElementChild!.isEqualNode(fresh.lastElementChild))
          target.lastElementChild!.replaceWith(fresh.lastElementChild!)
        if (!shape.isEqualNode(fresh.firstElementChild)) shape.replaceWith(fresh.firstElementChild!)
      } else shape.style.setProperty('--track', (f.track ?? 0) + 'deg')
    }
  }
  for (const b of buttons.values()) b.remove()
  for (const b of contacts.values()) b.remove()
}

export function refreshAnalysis(root: HTMLElement, s: Snapshot, v: View, tracks: Tracks, now: number) {
  const next = document.createElement('template')
  next.innerHTML = v.page === 1 ? airspace(s, v, tracks, now, []) : hunter(s, v, now)
  const desired = next.content
  if (v.page === 1) refreshTraffic(root, s.flights, activeFlight(s, v))
  else reconcileButtons(root.querySelector('.list')!, desired.querySelector('.list')!, '.item')
  const replaceContent = (selector: string) => {
    const old = root.querySelector(selector),
      fresh = desired.querySelector(selector)
    if (old && fresh && !old.isEqualNode(fresh)) old.replaceWith(fresh)
  }
  replaceContent('.stamp')
  replaceContent('.inspector>.section')
  replaceContent('.filter>small')
  const ident = root.querySelector('.ident')!,
    fresh = desired.querySelector('.ident')!
  if (!!ident.querySelector('.section') !== !!fresh.querySelector('.section')) {
    replaceContent('.ident')
    replaceContent('.telemetry')
  } else {
    replaceContent('.ident small')
    replaceContent('.ident h1')
    replaceContent('.ident>span')
    replaceContent('.facts')
    replaceContent('.profile')
    const tune = root.querySelector<HTMLButtonElement>('[data-a="openBurst"]')
    if (tune)
      tune.dataset.v = desired.querySelector<HTMLButtonElement>('[data-a="openBurst"]')!.dataset.v
  }
}
