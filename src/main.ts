import { app, BrowserWindow, dialog, ipcMain, shell, session } from 'electron'
import { open } from 'node:fs/promises'
import { wavHeader } from './store.ts'
import { statSync, readFileSync } from 'node:fs'
import { previewBookmarks } from './import.ts'
import { join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { request, subscribe } from './client.ts'
import { parseCommand } from './domain.ts'
import { profileName, endpoint } from './protocol.ts'
import type { Snapshot } from './station.ts'
import { captureFolder } from './store.ts'
const args = process.argv.slice(app.isPackaged ? 1 : 2)
const profile = profileName(
  args.includes('--profile') ? (args[args.indexOf('--profile') + 1] ?? 'home') : 'home'
)
const page = pathToFileURL(join(__dirname, 'ui', 'index.html')).href
let win: BrowserWindow | null = null,
  unsubscribe: (() => void) | undefined
let watching = false
const trusted = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) =>
  !!win &&
  e.sender === win.webContents &&
  e.senderFrame?.url === page &&
  e.senderFrame === win.webContents.mainFrame
async function observe() {
  if (watching || !win) return
  watching = true
  try {
    const stop = await subscribe(profile, (event) => {
      if (!win || win.isDestroyed()) return
      win.webContents.send('station:event', event)
      if (event.type === 'error' && event.message === 'Station disconnected') {
        unsubscribe?.()
        unsubscribe = undefined
        watching = false
      }
    })
    if (!win) stop()
    else unsubscribe = stop
  } catch (e) {
    watching = false
    win?.webContents.send('station:event', { type: 'error', message: String(e) })
  }
}
ipcMain.on('station:observe', (e) => {
  if (trusted(e)) void observe()
})
ipcMain.handle('station:request', async (e, command: unknown) => {
  if (!trusted(e) || !win) throw Error('Untrusted frame')
  if (typeof command === 'object' && command && 'op' in command) {
    if (command.op === 'import') {
      const selected = await dialog.showOpenDialog(win, {
        properties: ['openFile'],
        title: 'Import SDR++ memories',
        defaultPath: join(
          process.env.LOCALAPPDATA ?? '',
          'Programs',
          'SDRPlusPlus',
          'frequency_manager_config.json'
        ),
        filters: [{ name: 'SDR++ frequency manager', extensions: ['json'] }]
      })
      const path = selected.filePaths[0]
      if (!path) return null
      if (statSync(path).size > 4 * 1024 * 1024) throw Error('Memory list is too large.')
      return previewBookmarks(JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')), [])
    }
    if (command.op === 'browse') {
      const result = await dialog.showOpenDialog(win, {
        properties: ['openFile'],
        filters: [
          { name: 'Unsigned 8-bit I/Q', extensions: ['sigmf-data', 'cu8', 'uc8', 'iq', 'raw', 'bin'] }
        ]
      })
      return result.filePaths[0] ?? ''
    }
    if (['reveal', 'preview'].includes(String(command.op)) && 'id' in command) {
      const state = (await request(profile, { op: 'status' })) as Snapshot
      const file = state.journal.find((item) => item.id === command.id)?.file
      if (!file || !resolve(file).startsWith(captureFolder(endpoint(profile).dir) + sep))
        throw Error('Recording unavailable')
      if (command.op === 'preview') {
        if (!file.endsWith('.wav')) throw Error('Only WAV audio can be previewed')
        const fd = await open(file, 'r')
        try {
          const output = Buffer.alloc(44 + 60 * 96000)
          const { bytesRead } = await fd.read(output)
          if (bytesRead <= 44 || output.toString('ascii', 0, 4) !== 'RIFF')
            throw Error('Invalid WAV recording')
          wavHeader(bytesRead - 44).copy(output)
          return output.buffer.slice(0, bytesRead)
        } finally {
          await fd.close()
        }
      }
      shell.showItemInFolder(file)
      return
    }
  }
  const cmd = parseCommand(command)
  if (cmd.op === 'shutdown') throw Error('Use the CLI to shut down a station')
  const result = await request(profile, cmd)
  if (!watching) void observe()
  return result
})
const openWindow = async () => {
  win = new BrowserWindow({
    title: 'Bandshift',
    width: 1520,
    height: 960,
    minWidth: 990,
    minHeight: 715,
    backgroundColor: '#141b22',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      backgroundThrottling: false
    }
  })
  win.setMenu(null)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  if (process.env.BANDSHIFT_HEADLESS !== '1') win.once('ready-to-show', () => win?.show())
  win.on('closed', () => {
    unsubscribe?.()
    unsubscribe = undefined
    watching = false
    win = null
  })
  await win.loadURL(page)
}
app.setAppUserModelId('com.fuiste.bandshift')
app.on('window-all-closed', () => app.quit())
void app
  .whenReady()
  .then(async () => {
    session.defaultSession.setPermissionRequestHandler((_web, _permission, respond) => respond(false))
    session.defaultSession.setPermissionCheckHandler(() => false)
    await openWindow()
  })
  .catch((e) => {
    dialog.showErrorBox('Bandshift could not open', String(e))
    app.quit()
  })
