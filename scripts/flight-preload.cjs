// Isolated renderer fixture. No driver lookup, local profile or background station.
const { contextBridge, ipcRenderer } = require('electron')
let receive
const local = { lat: 47.57, lon: -122.38 }
const regional = { lat: -17.8, lon: 179.5 }

// Independent great-circle destinations. The eastern 200 NM target off Fiji
// crosses the date line, while the western one stays in the same hemisphere.
function destination(center, bearing, nm) {
  const rad = Math.PI / 180
  const arc = (nm * 1852) / 6371008.8
  const phi = center.lat * rad
  const lat = Math.asin(
    Math.sin(phi) * Math.cos(arc) + Math.cos(phi) * Math.sin(arc) * Math.cos(bearing)
  )
  const delta = Math.atan2(
    Math.sin(bearing) * Math.sin(arc) * Math.cos(phi),
    Math.cos(arc) - Math.sin(phi) * Math.sin(lat)
  )
  return { lat: lat / rad, lon: ((center.lon + delta / rad + 540) % 360) - 180 }
}

const snapshot = (count, step = 0, center = local) => ({
  revision: 1,
  running: true,
  feed: 'off',
  drops: 0,
  sources: [{ id: 'demo', rate: 2400000, driver: 'Simulation' }],
  config: { source: 'demo', hz: 1090000000, job: 'adsb', mode: 'ADSB' },
  center,
  inputs: { sbs: '' },
  flights: Array.from({ length: count }, (_, i) => {
    const angle = Math.PI / 2 - i * 2.39996 - step * 0.0002
    const position =
      center === local
        ? destination(local, angle, (0.04 + 0.41 * (i / count)) * 0.674 * 60)
        : i < 4
          ? destination(regional, (i * Math.PI) / 2, 200)
          : destination(regional, angle, i === 4 ? 0 : 190 * (i / count))
    return {
      hex: ((center === local ? 0xd00000 : 0xd10000) + i).toString(16).toUpperCase(),
      callsign: 'BND' + (100 + i),
      track: (i * 17) % 360,
      alt: 3600 + i * 10 + step,
      speed: 215,
      ...position,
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
  region: (step) => receive({ type: 'status', state: snapshot(100, step, regional) }),
  resize: (width, height) => ipcRenderer.send('resize', width, height)
})
