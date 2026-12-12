// Isolated renderer fixture. No driver lookup, local profile or background station.
const { contextBridge, ipcRenderer } = require('electron')
let receive
const center = { lat: 47.57, lon: -122.38 }
const snapshot = (count, step = 0) => ({
  revision: 1,
  running: true,
  feed: 'off',
  drops: 0,
  sources: [{ id: 'demo', rate: 2400000, driver: 'Simulation' }],
  config: { source: 'demo', hz: 1090000000, job: 'adsb', mode: 'ADSB' },
  center,
  inputs: { sbs: '' },
  flights: Array.from({ length: count }, (_, i) => {
    const a = i * 2.39996,
      radius = 0.04 + 0.41 * (i / count)
    return {
      hex: (0xd00000 + i).toString(16).toUpperCase(),
      callsign: 'BND' + (100 + i),
      track: (i * 17) % 360,
      alt: 3600 + i * 10 + step,
      speed: 215,
      lat: center.lat + radius * Math.sin(a) + step * 0.0001,
      lon: center.lon + radius * Math.cos(a),
      seen: Date.now()
    }
  })
})
contextBridge.exposeInMainWorld('bandshift', {
  request: async ({ op }) => {
    if (op !== 'status') throw Error('unexpected station command ' + op)
    return snapshot(8)
  },
  subscribe: (callback) => {
    receive = callback
    return () => {
      receive = undefined
    }
  }
})
contextBridge.exposeInMainWorld('fixture', {
  tracks: (count, step) => receive({ type: 'status', state: snapshot(count, step) }),
  resize: (width, height) => ipcRenderer.send('resize', width, height)
})
