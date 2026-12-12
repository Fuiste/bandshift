import {
  initialView,
  update,
  listening,
  jobs,
  task,
  pageFor,
  selected,
  mhz,
  duration,
  spectrumKey
} from './model.mjs'
import { flightMap } from './airspace.mjs'
import { monitor } from './audio.mjs'
import { frameCanvas, spectrum, tuneAt } from './spectrum.mjs'
import { header, footer, receiver, meter, btn, esc } from './receiver.mjs'
import {
  activeFlight,
  airspace,
  flightHistory,
  hunter,
  detections,
  closest,
  burstChart,
  refreshAnalysis
} from './analysis.mjs'
import { projects, laboratory, logbook, refreshReports } from './lab.mjs'
import { fieldDesk } from './field.mjs'
import { previewMemories, mergeMemories } from './memories.mjs'
import { popup } from './dialogs.mjs'

const find = (q) => document.querySelector(q)
const app = find('#console'),
  dialog = find('dialog'),
  notice = find('#notice')
const station = window.bandshift,
  desk = fieldDesk()
const audio = monitor((message) => notify(message)),
  scope = spectrum(),
  mapChart = flightMap(),
  tracks = flightHistory()
let state,
  view = initialView,
  modal,
  busy = false,
  toast,
  dial,
  debounce,
  resizing,
  lastPage
let baseTune, pendingHz, refreshId, prevFocus

function notify(text) {
  clearTimeout(toast)
  notice.textContent = text
  toast = setTimeout(() => {
    notice.textContent = ''
  }, 2300)
}
function selection() {
  const form = find('form#import')
  const choices = new Set(new FormData(form).getAll('merge').map(Number))
  const result = mergeMemories(modal.preview, choices)
  const { added, replaced, bank } = result
  find('#merge-count').textContent =
    added + ' new · ' + replaced + ' renamed · ' + bank.length + ' / 512 slots'
  form.querySelector('button[type="submit"]').disabled = added + replaced === 0 || bank.length > 512
  return bank
}
function releasePreview() {
  const player = find('dialog audio')
  if (!player) return
  player.pause()
  URL.revokeObjectURL(player.src)
  player.remove()
  audio.preview(false)
}
function open(kind, values = {}) {
  releasePreview()
  modal = { kind, config: state.config, ...values }
  if (!dialog.open) prevFocus = document.activeElement
  dialog.innerHTML = popup(state, modal)
  if (!dialog.open) dialog.showModal()
  if (kind === 'import') selection()
  const first = dialog.querySelector('[autofocus]')
  if (first) {
    first.focus()
    first.select()
  }
}
function close() {
  releasePreview()
  modal = undefined
  if (dialog.open) dialog.close()
}
function failure(error) {
  const message = error?.message ?? String(error)
  if (state) open('error', { message })
  else
    app.innerHTML = `<main class="idle"><section><small>Station offline</small><h1>Bandshift</h1><p>${esc(message)}</p>${btn('retry', '', 'Reconnect', '', 'primary')}</section></main>`
}
function clock() {
  if (find('#field')) desk.draw(find('#field'), find('#feedback'), Date.now())
  const time = find('time')
  if (time) time.textContent = new Date().toISOString().slice(11, 19)
  const elapsed = find('#elapsed')
  if (elapsed && state.recording)
    elapsed.textContent = duration(Math.max(0, (Date.now() - state.recording.started) / 1000))
  const delay = find('#delay')
  if (delay)
    delay.textContent = !state.running
      ? 'Off'
      : audio.blocked
        ? 'Enable'
        : !audio.playing
          ? 'Paused'
          : audio.delay > 0.5
            ? '−' + Math.round(audio.delay) + 's'
            : 'Live'
  const seek = find('[data-field="seek"]')
  if (seek && !seek.matches(':active')) seek.value = -audio.delay
  const wave = find('#audio')
  if (wave) audio.draw(...frameCanvas(wave))
}
function paint(time) {
  refreshId = undefined
  if (!state) return
  const spectrumEl = find('#spectrum'),
    chart = find('#raster'),
    map = find('#sound')
  if (spectrumEl) {
    scope.draw(spectrumEl, state, view)
    meter(app, scope.latest)
  }
  if (map && mapChart(map, state, view, tracks, time)) repaint()
  if (chart) burstChart(chart, state, view, Date.now())
}
function repaint() {
  if (!refreshId) refreshId = requestAnimationFrame(paint)
}
function render() {
  if (!state) return
  const same = lastPage === view.page
  const scroll = same
    ? ['.bank', '.list', '.entries', '.info', '.vessels'].map((q) => [q, find(q)?.scrollTop])
    : []
  const focus = prevFocus ?? document.activeElement
  prevFocus = undefined
  lastPage = view.page
  const now = Date.now()
  const body = [
    () => receiver(state, view, audio),
    () => airspace(state, view, tracks, now),
    () => hunter(state, view, now),
    () => laboratory(state, view, now, desk),
    () => logbook(state, view)
  ][view.page]()
  app.innerHTML = header(view) + body + footer(state)
  for (const [q, y] of scroll) if (y && find(q)) find(q).scrollTop = y
  if (same && !dialog.open && focus?.matches('button,input,select,.dial')) {
    const match = [...app.querySelectorAll('button,input,select,.dial')].find((el) =>
      focus.dataset.a
        ? el.dataset.a === focus.dataset.a && el.dataset.v === focus.dataset.v
        : focus.dataset.field
          ? el.dataset.field === focus.dataset.field
          : el.matches('.dial')
    )
    match?.focus({ preventScroll: true })
  }
  clock()
  repaint()
}

function acceptSnapshot(next, force = false) {
  const old = state
  if (old && next.revision < old.revision) {
    if (force) render()
    return
  }
  if (!old || spectrumKey(old) !== spectrumKey(next)) {
    scope.reset()
    audio.reset()
    view = { ...view, frozen: false }
  }
  if (!old || old.inputs.sbs !== next.inputs.sbs) tracks.reset()
  state = next
  desk.configure(next)
  tracks.update(next.flights, Date.now())
  if (!next.flights.some((f) => f.hex === view.flight))
    view = { ...view, flight: next.flights[0]?.hex ?? null }
  if (!old) view = { ...view, page: pageFor(next.config.job) }
  if (!force && (modal || document.activeElement?.matches('input:active'))) return
  const changed =
    !old || old.revision !== next.revision || old.error !== next.error || old.running !== next.running
  if (force || changed) return render()
  if (find('#drops')) find('#drops').textContent = state.drops + ' dropped'
  if (view.page === 1 || view.page === 2) {
    refreshAnalysis(app, state, view, tracks, Date.now())
    repaint()
  }
  if (view.page === 3) refreshReports(state, view, Date.now())
}
function event(message) {
  if (message.type === 'status') {
    acceptSnapshot(message.state)
    return
  }
  if (message.type === 'error') {
    if (message.message === 'Station disconnected') {
      close()
      clearTimeout(debounce)
      pendingHz = undefined
      state = undefined
      audio.reset()
      scope.reset()
      failure(Error('Connection lost. Reconnect to check the receiver and any ongoing recording.'))
    } else notify(message.message)
    return
  }
  if (!state?.running || state.config.job !== 'listen') return
  desk.accept(message, Date.now())
  if (message.type === 'audio') audio.push(message.pcm)
  if (message.type === 'spectrum') {
    scope.push(message, view, performance.now(), state)
    if (view.page === 0 && !view.frozen) repaint()
  }
}

async function apply(plan, destination) {
  const next = await station.request({ op: 'apply', id: plan.id, revision: plan.revision })
  close()
  scope.hold(false)
  view = {
    ...view,
    page: destination ?? pageFor(next.config.job),
    full: view.full && next.config.job === 'listen',
    frozen: false
  }
  acceptSnapshot(next, true)
  if (!next.error) notify(jobs[next.config.job] + ' · ' + mhz(next.config.hz) + ' MHz')
}
async function tune(config, destination) {
  const plan = await station.request({ op: 'plan', config })
  if (plan.impacts.length) open('handoff', { plan, destination })
  else await apply(plan, destination)
}
async function command(input, text) {
  const next = await station.request(input)
  close()
  acceptSnapshot(next, true)
  if (text) notify(text)
}
function addMemory(p) {
  const bank = [p, ...state.bank.filter((q) => p.hz !== q.hz || p.mode !== q.mode)]
  return command({ op: 'bank', bank, revision: state.revision }, 'Saved to memories')
}
function pin() {
  if (view.page === 1) {
    const f = activeFlight(state, view)
    if (f)
      return command(
        {
          op: 'pin',
          name: f.callsign?.trim() || f.hex,
          hz: 1090000000,
          mode: 'ADSB',
          detail: [
            f.hex,
            f.alt != null ? f.alt + ' ft' : '',
            f.speed != null ? f.speed + ' kt' : '',
            f.lat != null && f.lon != null ? f.lat.toFixed(4) + ', ' + f.lon.toFixed(4) : ''
          ]
            .filter(Boolean)
            .join(' · ')
        },
        'Track logged'
      )
  } else {
    const b = detections(state, view, Date.now()).selected
    if (b)
      return command(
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
}
async function action(a, v) {
  const s = state,
    r = s?.config
  switch (a) {
    case 'retry':
      return command({ op: 'status' })
    case 'close':
      close()
      break
    case 'dialog':
      return open(v)
    case 'accept':
      return apply(modal.plan, modal.destination)
    case 'import': {
      const incoming = await station.request({ op: 'import' })
      if (incoming)
        open('import', { preview: previewMemories(state.bank, incoming), revision: state.revision })
      return
    }
    case 'selectImports':
    case 'clearImports':
      dialog.querySelectorAll('[name="merge"]').forEach((box) => {
        box.checked = a === 'selectImports' && box.defaultChecked
      })
      selection()
      return
    case 'merge':
      return command({ op: 'bank', bank: selection(), revision: modal.revision }, 'Bookmarks imported')
    case 'rescan':
      acceptSnapshot(await station.request({ op: 'sources' }))
      return open('sources')
    case 'browse': {
      const file = await station.request({ op: 'browse' })
      if (file && find('input[name="file"]')) find('input[name="file"]').value = file
      return
    }
    case 'inputs':
      await command({ op: a, ...v }, 'Input settings saved')
      return view.page === 1 ? undefined : open('sources')
    case 'center':
      return command({ op: a, ...v }, 'Map center saved')
    case 'source': {
      const config = v === 'file' ? { source: v, hz: s.inputs.fileHz } : { source: v }
      return tune(config)
    }
    case 'direct':
      return tune({ direct: !r.direct })
    case 'auto':
      return tune({ gain: r.gain === null ? 32 : null })
    case 'power':
      return s.running ? open('stop') : tune({})
    case 'stop':
      return command({ op: 'stop' }, 'Receiver released')
    case 'return':
      return tune(s.previous ?? listening(94900000, 'WFM'))
    case 'manual':
      return tune(listening(v.hz, v.mode))
    case 'adsb':
      return tune(task(a))
    case 'hunt':
      return tune({ ...task(a), bw: 800000, ...v })
    case 'openBurst':
      return tune(listening(+v, 'NFM'))
    case 'plates':
      view = { ...view, instrument: false }
      break
    case 'instrument':
      view = { ...view, instrument: true }
      break
    case 'experiment':
      view = { ...update(view, a, v), instrument: false }
      break
    case 'saveLab':
      return desk.export()
    case 'reference':
      desk.reference()
      notify('Reference saved. Averaging new samples.')
      break
    case 'resetLab':
      desk.reset()
      break
    case 'openLab': {
      const p = projects[view.experiment]
      view = { ...view, instrument: true }
      return tune(listening(p.hz, p.mode), p.id === 5 ? 0 : 3)
    }
    case 'note': {
      const { hz, mode } = modal.config
      view = { ...view, entry: null }
      return command(
        { op: 'pin', name: v.name.trim(), hz, mode, detail: v.detail.trim() },
        'Note saved to logbook'
      )
    }
    case 'pin':
      return pin()
    case 'preview': {
      const entry = s.journal.find((e) => e.id === v)
      if (!entry) return
      const wav = await station.request({ op: 'preview', id: v })
      open('preview', { entry })
      const player = find('dialog audio')
      audio.preview(true)
      player.addEventListener(
        'error',
        () => failure(Error('Could not play the saved WAV. Check the recording in its folder.')),
        { once: true }
      )
      player.src = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }))
      player.volume = audio.volume / 100
      return
    }
    case 'replay': {
      const entry = s.journal.find((e) => e.id === v)
      if (!entry) return
      const stopFile = s.running && r.source === 'file' && s.inputs.file !== entry.file
      return open('replay', { entry, stopFile, revision: s.revision })
    }
    case 'applyReplay': {
      const { entry, stopFile, revision } = modal
      if (s.revision !== revision) throw Error('Station changed. Select this recording again.')
      if (stopFile) acceptSnapshot(await station.request({ op: 'stop' }))
      if (state.inputs.file !== entry.file) {
        acceptSnapshot(await station.request({ op: 'inputs', file: entry.file, fileHz: entry.hz }))
      }
      const job = entry.mode === 'IQ' ? 'hunt' : entry.mode === 'ADSB' ? 'adsb' : 'listen'
      return tune({ source: 'file', job, mode: entry.mode, hz: entry.hz })
    }
    case 'reveal':
      return station.request({ op: 'reveal', id: v })
    case 'recall': {
      const e = s.journal.find((e) => e.id === v)
      if (!e) return
      if (e.mode === 'ADSB') {
        const f = s.flights.find(
          (f) => f.callsign === e.name || f.hex === e.name || e.detail.includes(f.hex)
        )
        view = { ...view, page: 1, flight: f?.hex ?? null }
        if (!f) notify('This aircraft is no longer in the active track list')
      } else if (e.mode === 'IQ') view = { ...view, page: 2 }
      else return tune(listening(e.hz, e.mode))
      break
    }
    case 'mode':
      return tune({ mode: v })
    case 'bw':
    case 'gain':
    case 'squelch':
    case 'step':
    case 'hz':
      return tune({ [a]: Number(v) })
    case 'bookmark': {
      const p = s.bank[v]
      return tune(listening(p.hz, p.mode))
    }
    case 'memory':
      return addMemory(v)
    case 'mem': {
      const p = selected(s)
      if (p)
        return command(
          { op: 'bank', bank: s.bank.filter((q) => q !== p), revision: s.revision },
          'Removed from memories'
        )
      return open('memory')
    }
    case 'clip':
      return command({ op: 'clip' }, 'Audio saved to logbook')
    case 'record':
      return command(
        { op: 'record', kind: s.recording ? 'stop' : v || 'audio' },
        s.recording ? 'Recording saved' : 'Recording started'
      )
    case 'listen':
      if (!s.running) return tune({})
      if (audio.blocked) audio.activate()
      else audio.toggle()
      break
    case 'mute':
      audio.mute()
      break
    case 'volume':
      audio.setVolume(+v)
      break
    case 'rewind':
      audio.seek(+v)
      break
    default:
      view = update(view, a, v)
      if (view.page === 1 && !modal && a === 'flight') {
        refreshAnalysis(app, state, view, tracks, Date.now())
        return repaint()
      }
      if (view.page === 1 && !modal && (a === 'mapZoom' || (a === 'toggle' && v === 'rings'))) {
        const [plus, minus] = app.querySelectorAll('[data-a="mapZoom"]')
        plus.disabled = view.mapZoom >= 4
        minus.disabled = view.mapZoom <= 0.125
        if (a === 'toggle') app.querySelector('[data-v="rings"]').classList.toggle('on', view.rings)
        return repaint()
      }
      if (a === 'toggle' && v === 'peak') scope.clearPeak()
      if (a === 'toggle' && v === 'frozen') scope.hold(view.frozen)
      close()
  }
  render()
}
// Wheel and pointer motion can exceed the radio's retune rate. Keep only the latest target.
function queueTune(hz) {
  if (modal) return
  pendingHz = hz
  clearTimeout(debounce)
  debounce = setTimeout(commitTune, 80)
}
function commitTune() {
  if (modal || pendingHz == null || busy) return
  const hz = pendingHz
  pendingHz = undefined
  if (hz !== state.config.hz) dispatch('hz', hz)
}
async function dispatch(a, v = '') {
  if (a === 'stepBy')
    return queueTune((pendingHz ?? baseTune ?? state.config.hz) + v * state.config.step)
  if (busy) return
  if (a !== 'hz') pendingHz = undefined
  busy = true
  if (a === 'hz') baseTune = v
  try {
    await action(a, v)
  } catch (error) {
    failure(error)
  } finally {
    busy = false
    baseTune = undefined
    if (modal) pendingHz = undefined
    else if (pendingHz != null) commitTune()
  }
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-a]')
  if (b) {
    e.preventDefault()
    dispatch(b.dataset.a, b.dataset.v)
    return
  }
  if (e.target === dialog) {
    const r = dialog.getBoundingClientRect()
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
      dispatch('close')
  }
  if (e.target.id === 'spectrum') dispatch('hz', tuneAt(e.target.clientWidth, e.offsetX, state, view))
  if (e.target.id === 'raster') {
    const b = closest(state, view, Date.now(), e.target.clientWidth, e.offsetX)
    if (b) dispatch('burst', b.hz)
  }
})
dialog.addEventListener('cancel', (e) => {
  e.preventDefault()
  dispatch('close')
})
dialog.addEventListener('change', (e) => {
  if (e.target.name === 'merge') selection()
})
dialog.addEventListener('submit', (e) => {
  e.preventDefault()
  const fields = Object.fromEntries(new FormData(e.target))
  const hz = Math.round(+fields.freq * 1e6)
  switch (e.target.id) {
    case 'note':
      return dispatch('note', fields)
    case 'import':
      return dispatch('merge')
    case 'center':
      return dispatch('center', { lat: +fields.lat, lon: +fields.lon })
    case 'inputs':
      return dispatch('inputs', { ...fields, fileHz: Math.round(+fields.fileHz * 1e6) })
    case 'huntRange':
      return dispatch('hunt', { hz, bw: Math.round(+fields.span * 1000) })
    case 'memory':
      return dispatch('memory', { name: fields.tag.trim(), hz, mode: fields.mode })
    case 'tune':
      return dispatch('manual', { hz, mode: fields.mode })
  }
})
app.addEventListener('input', (e) => {
  const el = e.target
  if (el.type !== 'range') return
  if (el.dataset.field === 'volume') audio.setVolume(+el.value)
  if (['phase', 'slant'].includes(el.dataset.field)) desk.adjust(el.dataset.field, +el.value)
  el.style.setProperty('--level', (100 * (+el.value - +el.min)) / (+(el.max || 100) - +el.min) + '%')
  const label = el.nextElementSibling
  if (label?.tagName === 'OUTPUT')
    label.textContent = el.value + ' ' + label.textContent.split(' ').at(-1)
})
app.addEventListener('change', (e) => {
  const el = e.target,
    f = el.dataset.field
  if (f && !['phase', 'slant'].includes(f))
    dispatch(f === 'seek' ? 'rewind' : f, f === 'seek' ? -el.value : el.value)
})
app.addEventListener(
  'wheel',
  (e) => {
    if (e.target.closest('.map') && e.deltaY && !modal) {
      e.preventDefault()
      const pixels = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 200 : 1)
      dispatch('mapZoom', 2 ** Math.max(-1, Math.min(1, -pixels / 240)))
      return
    }
    if (e.target.closest('.dial') || e.target.id === 'spectrum') {
      e.preventDefault()
      dispatch('stepBy', -Math.sign(e.deltaY))
    }
  },
  { passive: false }
)
app.addEventListener('pointerdown', (e) => {
  if (e.target.closest('.dial')) {
    e.preventDefault()
    dial = { from: e.clientY, hz: state.config.hz }
    app.setPointerCapture(e.pointerId)
  }
})
app.addEventListener('pointermove', (e) => {
  if (dial && !modal) queueTune(dial.hz + Math.round((dial.from - e.clientY) / 9) * state.config.step)
  const cross = find('.cursor'),
    el = e.target
  if (!cross) return
  cross.style.display = el.id === 'spectrum' ? 'block' : 'none'
  if (el.id === 'spectrum') {
    cross.style.left = e.offsetX + 'px'
    cross.innerHTML =
      '<span style="left:' +
      (e.offsetX > el.clientWidth - 150 ? -132 : 8) +
      'px">' +
      mhz(tuneAt(el.clientWidth, e.offsetX, state, view)) +
      ' MHz</span>'
  }
})
app.addEventListener('pointerleave', () => {
  if (find('.cursor')) find('.cursor').style.display = 'none'
})
app.addEventListener('lostpointercapture', () => {
  dial = null
})
document.addEventListener('keydown', (e) => {
  if (modal || !state) return
  const k = e.key.toLowerCase()
  const run = (a, v) => {
    e.preventDefault()
    dispatch(a, v)
  }
  if (k === 'k' && (e.ctrlKey || e.metaKey)) return run('dialog', 'command')
  if (e.ctrlKey || e.altKey || e.metaKey || e.target.matches('select,input')) return
  if (k === '?') return run('dialog', 'shortcuts')
  if (/^[1-5]$/.test(k)) return run('page', +k - 1)
  if (k === 'escape' && view.full) return run('toggle', 'full')
  if (state.config.job !== 'listen' || view.page !== 0) return
  if (k === 'l') run('dialog', 'note')
  if (k === 'f') run('dialog', 'tune')
  if (k === 'p' && state.running) run('toggle', 'frozen')
  if (k === 'r' && !e.repeat && state.running) run('record')
  if (k === 'm') run('mute')
  if (k === ' ' && !e.target.matches('button:focus-visible')) run('listen')
  if (['arrowright', 'arrowup', 'arrowleft', 'arrowdown'].includes(k))
    run('stepBy', ['arrowright', 'arrowup'].includes(k) ? 1 : -1)
})
window.addEventListener('resize', () => {
  if (view.page === 1) {
    // Chromium dispatches resize once before the frame callbacks. Fit the
    // backing store to the new viewport before another frame can stretch it.
    if (refreshId) cancelAnimationFrame(refreshId)
    return paint(performance.now())
  }
  clearTimeout(resizing)
  resizing = setTimeout(repaint, 80)
})
document.addEventListener('visibilitychange', repaint)
document.fonts.ready.then(repaint)
const timer = setInterval(clock, 200)
const unsubscribe = station.subscribe(event)
window.addEventListener(
  'pagehide',
  () => {
    clearInterval(timer)
    unsubscribe()
    audio.close()
  },
  { once: true }
)
dispatch('retry')
