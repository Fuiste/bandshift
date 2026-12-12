import type { Model } from './program.ts'
import { button, submit, type Intent } from './messages.ts'
import { mhz } from './model.ts'
import { tuneAt } from './spectrum.mjs'
import { closest } from './analysis.mjs'
import type { Dispatch } from './runtime.ts'

export function controls(
  app: HTMLElement,
  dialog: HTMLDialogElement,
  read: () => Model,
  dispatch: Dispatch,
  selection: () => void,
  adjust: (field: 'volume' | 'phase' | 'slant', value: number) => void,
  signal: AbortSignal
) {
  const run = (intent?: Intent) => {
    if (intent) dispatch(intent)
  }
  const options = { signal }
  let dial: { from: number; hz: number } | undefined
  document.addEventListener(
    'click',
    (e) => {
      const el = e.target
      if (!(el instanceof Element)) return
      const b = el.closest<HTMLButtonElement>('button[data-a]')
      if (b) {
        e.preventDefault()
        run(button(b.dataset.a ?? '', b.dataset.v))
        return
      }
      if (el === dialog) {
        const r = dialog.getBoundingClientRect()
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
          dispatch({ type: 'close' })
      }
      const { state, view } = read()
      if (!state) return
      if (el.id === 'spectrum')
        dispatch({ type: 'hz', value: tuneAt(el.clientWidth, e.offsetX, state, view) })
      if (el.id === 'raster') {
        const b = closest(state, view, Date.now(), el.clientWidth, e.offsetX)
        if (b) dispatch({ type: 'burst', value: b.hz })
      }
    },
    options
  )
  dialog.addEventListener(
    'cancel',
    (e) => {
      e.preventDefault()
      dispatch({ type: 'close' })
    },
    options
  )
  dialog.addEventListener(
    'change',
    (e) => {
      if (e.target instanceof HTMLInputElement && e.target.name === 'merge') selection()
    },
    options
  )
  dialog.addEventListener(
    'submit',
    (e) => {
      e.preventDefault()
      if (e.target instanceof HTMLFormElement) run(submit(e.target.id, new FormData(e.target)))
    },
    options
  )
  app.addEventListener(
    'input',
    (e) => {
      const el = e.target
      if (!(el instanceof HTMLInputElement) || el.type !== 'range') return
      const field = el.dataset.field
      if (field === 'volume' || field === 'phase' || field === 'slant') adjust(field, +el.value)
      el.style.setProperty(
        '--level',
        (100 * (+el.value - +el.min)) / (+(el.max || 100) - +el.min) + '%'
      )
      const label = el.nextElementSibling
      if (label?.tagName === 'OUTPUT')
        label.textContent = el.value + ' ' + label.textContent.split(' ').at(-1)
    },
    options
  )
  app.addEventListener(
    'change',
    (e) => {
      const el = e.target
      if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement)) return
      const field = el.dataset.field
      if (field === 'seek') run({ type: 'rewind', value: -el.value })
      else if (field) run(button(field, el.value))
    },
    options
  )
  app.addEventListener(
    'wheel',
    (e) => {
      const el = e.target
      if (!(el instanceof Element)) return
      if (el.closest('.map') && e.deltaY && !read().dialog) {
        e.preventDefault()
        const pixels = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 200 : 1)
        dispatch({ type: 'mapZoom', value: 2 ** Math.max(-1, Math.min(1, -pixels / 240)) })
        return
      }
      if (el.closest('.dial') || el.id === 'spectrum') {
        e.preventDefault()
        dispatch({ type: 'stepBy', value: -Math.sign(e.deltaY) })
      }
    },
    { signal, passive: false }
  )
  app.addEventListener(
    'pointerdown',
    (e) => {
      const state = read().state
      if (state && e.target instanceof Element && e.target.closest('.dial')) {
        e.preventDefault()
        dial = { from: e.clientY, hz: state.config.hz }
        app.setPointerCapture(e.pointerId)
      }
    },
    options
  )
  app.addEventListener(
    'pointermove',
    (e) => {
      const { state, view, dialog } = read()
      if (!state) return
      if (dial && !dialog)
        dispatch({
          type: 'dial',
          value: dial.hz + Math.round((dial.from - e.clientY) / 9) * state.config.step
        })
      const cross = app.querySelector<HTMLElement>('.cursor'),
        el = e.target
      if (!cross || !(el instanceof Element)) return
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
    },
    options
  )
  app.addEventListener(
    'pointerleave',
    () => {
      const cross = app.querySelector<HTMLElement>('.cursor')
      if (cross) cross.style.display = 'none'
    },
    options
  )
  app.addEventListener(
    'lostpointercapture',
    () => {
      dial = undefined
    },
    options
  )
  document.addEventListener(
    'keydown',
    (e) => {
      const { state, view, dialog } = read()
      if (dialog || !state || !(e.target instanceof Element)) return
      const k = e.key.toLowerCase()
      const send = (intent: Intent | undefined) => {
        e.preventDefault()
        run(intent)
      }
      if (k === 'k' && (e.ctrlKey || e.metaKey)) return send({ type: 'dialog', value: 'command' })
      if (e.ctrlKey || e.altKey || e.metaKey || e.target.matches('select,input')) return
      if (k === '?') return send({ type: 'dialog', value: 'shortcuts' })
      if (/^[1-5]$/.test(k)) return send(button('page', String(+k - 1)))
      if (k === 'escape' && view.full) return send({ type: 'toggle', value: 'full' })
      if (state.config.job !== 'listen' || view.page !== 0) return
      if (k === 'l') send({ type: 'dialog', value: 'note' })
      if (k === 'f') send({ type: 'dialog', value: 'tune' })
      if (k === 'p' && state.running) send({ type: 'toggle', value: 'frozen' })
      if (k === 'r' && !e.repeat && state.running) send({ type: 'record', value: 'audio' })
      if (k === 'm') send({ type: 'mute' })
      if (k === ' ' && !e.target.matches('button:focus-visible')) send({ type: 'listen' })
      if (['arrowright', 'arrowup', 'arrowleft', 'arrowdown'].includes(k))
        send({ type: 'stepBy', value: ['arrowright', 'arrowup'].includes(k) ? 1 : -1 })
    },
    options
  )
}
