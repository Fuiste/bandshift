import { contextBridge, ipcRenderer } from 'electron'
import type { Bridge, DesktopEvent } from './bridge.ts'
const bridge: Bridge = {
  request: (command) => ipcRenderer.invoke('station:request', command),
  subscribe: (callback) => {
    const forward = (_event: unknown, payload: DesktopEvent) => callback(payload)
    ipcRenderer.on('station:event', forward)
    ipcRenderer.send('station:observe')
    return () => ipcRenderer.removeListener('station:event', forward)
  }
}
contextBridge.exposeInMainWorld('bandshift', bridge)
