import { rangeTitle, regionalZoom, duration, spectrumKey, type Page } from './model.ts'
import type { Mount } from './runtime.ts'
import type { Dialog } from './messages.ts'
import { controls } from './controls.ts'
import { flightMap } from './airspace.ts'
import { monitor } from './audio.ts'
import { frameCanvas, spectrum } from './spectrum.ts'
import { header, footer, receiver, meter, btn, esc } from './receiver.ts'
import { airspace, flightHistory, hunter, burstChart, refreshAnalysis } from './analysis.ts'
import { laboratory, logbook, refreshReports } from './lab.ts'
import { fieldDesk } from './field.ts'
import { mergeMemories } from './memories.ts'
import { popup } from './dialogs.ts'

const find = <T extends HTMLElement = HTMLElement>(q: string) => document.querySelector<T>(q)

// Electron exposes the overlay geometry even when the display-mode query is false.
function nativeCaption(signal: AbortSignal) {
  const overlay = 'windowControlsOverlay' in navigator && navigator.windowControlsOverlay
  if (!(overlay instanceof EventTarget) || !('visible' in overlay)) return
  const sync = () =>
    document.documentElement.toggleAttribute('data-native-caption', overlay.visible === true)
  sync()
  overlay.addEventListener('geometrychange', sync, { signal })
}

export const mount: Mount = (read, dispatch, timers, loadChart) => {
  const app = find('#console')!,
    dialog = find<HTMLDialogElement>('dialog')!,
    notice = find('#notice')!
  const controller = new AbortController(),
    { signal } = controller
  nativeCaption(signal)
  const desk = fieldDesk(timers.afterDownload),
    scope = spectrum(),
    mapChart = flightMap(loadChart, repaint, notify),
    tracks = flightHistory(),
    audio = monitor(notify)
  let lastPage: Page | undefined, refreshId: number | undefined, prevFocus: Element | null | undefined

  function notify(text: string) {
    notice.textContent = text
    timers.notice(() => {
      notice.textContent = ''
    })
  }
  function selection() {
    const modal = read().dialog
    if (modal?.kind !== 'import') throw Error('No import in progress')
    const form = find<HTMLFormElement>('form#import')!
    const choices = new Set(new FormData(form).getAll('merge').map(Number))
    const { added, replaced, bank } = mergeMemories(modal.preview, choices)
    find('#merge-count')!.textContent =
      added + ' new · ' + replaced + ' renamed · ' + bank.length + ' / 512 slots'
    form.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled =
      added + replaced === 0 || bank.length > 512
    return bank
  }
  function releasePreview() {
    const player = find<HTMLAudioElement>('dialog audio')
    if (!player) return
    player.pause()
    URL.revokeObjectURL(player.src)
    player.remove()
    audio.preview(false)
  }
  function popupChanged(modal?: Dialog) {
    releasePreview()
    const { state } = read()
    if (!modal || !state) {
      if (dialog.open) dialog.close()
      return
    }
    if (!dialog.open) prevFocus = document.activeElement
    dialog.innerHTML = popup(state, modal)
    if (!dialog.open) dialog.showModal()
    if (modal.kind === 'import') selection()
    const first = dialog.querySelector<HTMLInputElement>('[autofocus]')
    first?.focus()
    first?.select()
  }
  function tick() {
    const { state } = read()
    if (!state) return
    const field = find<HTMLCanvasElement>('#field')
    if (field) desk.draw(field, find('#feedback'), Date.now())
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
    const seek = find<HTMLInputElement>('[data-field="seek"]')
    if (seek && !seek.matches(':active')) seek.value = String(-audio.delay)
    const wave = find<HTMLCanvasElement>('#audio')
    if (wave) {
      const [c, w, h] = frameCanvas(wave)
      audio.draw(c, w, h)
    }
  }
  function paint(time: number) {
    refreshId = undefined
    const { state, view } = read()
    if (!state) return
    const el = find<HTMLCanvasElement>('#spectrum'),
      chart = find<HTMLCanvasElement>('#raster'),
      map = find<HTMLCanvasElement>('#sound')
    if (el) {
      scope.draw(el, state, view)
      meter(app, scope.latest)
    }
    if (map && mapChart(map, state, view, tracks, time)) repaint()
    if (chart) burstChart(chart, state, view, Date.now())
  }
  function repaint() {
    if (refreshId === undefined && !signal.aborted) refreshId = requestAnimationFrame(paint)
  }
  function render() {
    const { state, view, offline } = read()
    if (!state) {
      if (offline)
        app.innerHTML =
          header() +
          '<main class="idle"><section><small>Station offline</small><h1>Bandshift</h1><p>' +
          esc(offline) +
          '</p>' +
          btn('retry', '', 'Reconnect', '', 'primary') +
          '</section></main>'
      return
    }
    const same = lastPage === view.page
    const scroll = same
      ? ['.bank', '.list', '.entries', '.info', '.vessels'].map((q) => [q, find(q)?.scrollTop] as const)
      : []
    const focus = prevFocus ?? document.activeElement
    prevFocus = undefined
    lastPage = view.page
    const now = Date.now()
    const body = (
      [
        () => receiver(state, view, audio),
        () => airspace(state, view, tracks, now),
        () => hunter(state, view, now),
        () => laboratory(state, view, now, desk),
        () => logbook(state, view)
      ] as const
    )[view.page]()
    app.innerHTML = header(view) + body + footer(state)
    for (const [q, y] of scroll) {
      const el = find(q)
      if (y && el) el.scrollTop = y
    }
    if (
      same &&
      !dialog.open &&
      focus instanceof HTMLElement &&
      focus.matches('button,input,select,.dial')
    ) {
      const match = [...app.querySelectorAll<HTMLElement>('button,input,select,.dial')].find((el) =>
        focus.dataset.a
          ? el.dataset.a === focus.dataset.a && el.dataset.v === focus.dataset.v
          : focus.dataset.field
            ? el.dataset.field === focus.dataset.field
            : el.matches('.dial')
      )
      match?.focus({ preventScroll: true })
    }
    tick()
    repaint()
  }

  controls(
    app,
    dialog,
    read,
    dispatch,
    selection,
    (field, value) => {
      if (field === 'volume') audio.setVolume(value)
      else desk.adjust(field, value)
    },
    signal
  )
  window.addEventListener(
    'resize',
    () => {
      if (read().view.page === 1) {
        if (refreshId !== undefined) cancelAnimationFrame(refreshId)
        return paint(performance.now())
      }
      timers.resize(repaint)
    },
    { signal }
  )
  document.addEventListener('visibilitychange', repaint, { signal })
  void document.fonts.ready.then(repaint)
  return {
    tick,
    close() {
      controller.abort()
      if (refreshId !== undefined) cancelAnimationFrame(refreshId)
      releasePreview()
      audio.close()
    },
    sample(event) {
      const { state, view } = read()
      if (!state) return
      desk.accept(event, Date.now())
      if (event.type === 'audio') audio.push(event.pcm)
      else {
        scope.push(event, view, performance.now(), state)
        if (view.page === 0 && !view.frozen) repaint()
      }
    },
    update(previous, next, telemetry) {
      const { state, view } = next,
        old = previous.state
      if (previous.dialog !== next.dialog) popupChanged(next.dialog)
      if (previous.view.frozen !== view.frozen) scope.hold(view.frozen)
      if (previous.view.peak !== view.peak) scope.clearPeak()
      if (old === state) return
      if (!old || !state || spectrumKey(old) !== spectrumKey(state)) {
        scope.reset()
        audio.reset()
      }
      if (!state) return
      if (!old || old.inputs.sbs !== state.inputs.sbs) tracks.reset()
      desk.configure(state)
      tracks.update(state.flights, Date.now())
      if (!telemetry || next.dialog || document.activeElement?.matches('input:active')) return
      if (
        !old ||
        old.revision !== state.revision ||
        old.error !== state.error ||
        old.running !== state.running
      )
        return render()
      const drops = find('#drops')
      if (drops) drops.textContent = state.drops + ' dropped'
      if (view.page === 1 || view.page === 2) {
        refreshAnalysis(app, state, view, tracks, Date.now())
        repaint()
      }
      if (view.page === 3) refreshReports(state, view, Date.now())
    },
    execute(cmd) {
      const { state, view } = read()
      switch (cmd.kind) {
        case 'render':
          return render()
        case 'notice':
          return notify(cmd.text)
        case 'analysis':
          if (state) refreshAnalysis(app, state, view, tracks, Date.now())
          return repaint()
        case 'map': {
          const [plus, minus] = app.querySelectorAll<HTMLButtonElement>('[data-a="mapZoom"]')
          if (plus) plus.disabled = view.mapZoom >= 4
          const fit = view.mapZoom === regionalZoom
          if (minus) minus.disabled = fit
          const range = find<HTMLButtonElement>('[data-a="mapRange"]')
          if (range) {
            range.classList.toggle('on', fit)
            range.title = rangeTitle(view.mapZoom)
            range.setAttribute('aria-pressed', String(fit))
          }
          app.querySelector('[data-v="rings"]')?.classList.toggle('on', view.rings)
          return repaint()
        }
        case 'listen':
          return audio.blocked ? audio.activate() : audio.toggle()
        case 'mute':
          return audio.mute()
        case 'volume':
          return audio.setVolume(cmd.value)
        case 'rewind':
          return audio.seek(cmd.value)
        case 'resetLab':
          return desk.reset()
        case 'reference':
          return desk.reference()
        case 'saveLab':
          return desk.export()
        case 'selectImports':
        case 'clearImports':
          dialog.querySelectorAll<HTMLInputElement>('[name="merge"]').forEach((box) => {
            box.checked = cmd.kind === 'selectImports' && box.defaultChecked
          })
          selection()
          break
        case 'merge':
          return dispatch({ type: 'merged', bank: selection() })
        case 'file': {
          const el = find<HTMLInputElement>('input[name="file"]')
          if (cmd.path && el) el.value = cmd.path
          break
        }
        case 'audio': {
          const player = find<HTMLAudioElement>('dialog audio')!
          audio.preview(true)
          player.addEventListener(
            'error',
            () =>
              dispatch({
                type: 'failed',
                message: 'Could not play the saved WAV. Check the recording in its folder.'
              }),
            { once: true, signal }
          )
          player.src = URL.createObjectURL(new Blob([cmd.wav], { type: 'audio/wav' }))
          player.volume = audio.volume / 100
          break
        }
      }
    }
  }
}
