import { contextBridge, ipcRenderer } from 'electron'
import type { StationEvent } from './station.ts'
contextBridge.exposeInMainWorld('bandshift', {
  request: (command: unknown) => ipcRenderer.invoke('station:request', command),
  subscribe: (callback: (event: StationEvent) => void) => {
    const forward = (_event: unknown, payload: StationEvent) => callback(payload)
    ipcRenderer.on('station:event', forward)
    ipcRenderer.send('station:observe')
    return () => ipcRenderer.removeListener('station:event', forward)
  }
})
