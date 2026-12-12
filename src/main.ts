import { app, BrowserWindow, dialog, ipcMain, shell, session } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as FiberHandle from 'effect/FiberHandle'
import * as FiberSet from 'effect/FiberSet'
import * as Stream from 'effect/Stream'
import type { DesktopEvent } from './bridge.ts'
import { clientLayer, StationClient } from './client.ts'
import { Desktop, DesktopError, execute } from './desktop.ts'
import { profileDirectory, profilePlatform } from './protocol.ts'

const args = process.argv.slice(app.isPackaged ? 1 : 2)
const profile = args.includes('--profile') ? (args[args.indexOf('--profile') + 1] ?? 'home') : 'home'
const page = pathToFileURL(join(__dirname, 'ui', 'index.html')).href
const fault = (cause: unknown) =>
  new DesktopError({ message: cause instanceof Error ? cause.message : String(cause) })

const host = (win: BrowserWindow) =>
  Desktop.of({
    directory: profileDirectory(profile),
    choose: (purpose) =>
      Effect.tryPromise({
        try: () =>
          dialog.showOpenDialog(
            win,
            purpose === 'import'
              ? {
                  properties: ['openFile'],
                  title: 'Import SDR++ memories',
                  defaultPath: join(
                    process.env.LOCALAPPDATA ?? '',
                    'Programs',
                    'SDRPlusPlus',
                    'frequency_manager_config.json'
                  ),
                  filters: [{ name: 'SDR++ frequency manager', extensions: ['json'] }]
                }
              : {
                  properties: ['openFile'],
                  filters: [
                    {
                      name: 'Unsigned 8-bit I/Q',
                      extensions: ['sigmf-data', 'cu8', 'uc8', 'iq', 'raw', 'bin']
                    }
                  ]
                }
          ),
        catch: fault
      }).pipe(Effect.map((result) => result.filePaths[0] ?? '')),
    reveal: (file) => Effect.try({ try: () => shell.showItemInFolder(file), catch: fault })
  })

const openWindow = Effect.acquireRelease(
  Effect.sync(() => {
    const win = new BrowserWindow({
      title: 'Bandshift',
      width: 1520,
      height: 960,
      minWidth: 990,
      minHeight: 715,
      backgroundColor: '#141b22',
      titleBarStyle: process.platform === 'win32' ? 'hidden' : 'default',
      titleBarOverlay:
        process.platform === 'win32'
          ? { color: '#171e24', symbolColor: '#edeade', height: 58 }
          : undefined,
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
    if (process.env.BANDSHIFT_HEADLESS !== '1') win.once('ready-to-show', () => win.show())
    return win
  }),
  (win) =>
    Effect.sync(() => {
      if (!win.isDestroyed()) win.destroy()
    })
)

const attach = Effect.fn('Electron.attach')(function* (win: BrowserWindow) {
  const trusted = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) =>
    !win.isDestroyed() &&
    e.sender === win.webContents &&
    e.senderFrame?.url === page &&
    e.senderFrame === win.webContents.mainFrame
  const send = (event: DesktopEvent) =>
    Effect.sync(() => {
      if (!win.isDestroyed()) win.webContents.send('station:event', event)
    })
  const client = yield* StationClient
  const listen = client.events.pipe(
    Stream.runForEach(send),
    Effect.catch((error) => send({ type: 'disconnected', message: error.message }))
  )
  const observe = yield* FiberHandle.makeRuntime<never>()
  const resume = () => {
    observe(listen, { onlyIfMissing: true })
  }
  const onObserve = (e: Electron.IpcMainEvent) => {
    if (trusted(e)) resume()
  }

  // Only Electron needs a Promise. Closing the window interrupts every pending
  // invoke and releases the single stream before disposing of the HTTP client.
  const invoke = yield* FiberSet.makeRuntimePromise<Effect.Services<ReturnType<typeof execute>>>()
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      ipcMain.handle('station:request', (e, input: unknown) =>
        invoke(
          trusted(e)
            ? execute(input).pipe(Effect.tap(() => Effect.sync(resume)))
            : Effect.fail(new DesktopError({ message: 'Untrusted frame' }))
        )
      )
      ipcMain.on('station:observe', onObserve)
    }),
    () =>
      Effect.sync(() => {
        ipcMain.removeHandler('station:request')
        ipcMain.off('station:observe', onObserve)
      })
  )
  yield* Effect.tryPromise({ try: () => win.loadURL(page), catch: fault })
  yield* Effect.callback<void>((resume) => {
    const close = () => resume(Effect.void)
    if (win.isDestroyed()) return close()
    win.once('closed', close)
    return Effect.sync(() => {
      win.off('closed', close)
    })
  })
})

const application = Effect.scoped(
  Effect.gen(function* () {
    yield* Effect.tryPromise({ try: () => app.whenReady(), catch: fault })
    session.defaultSession.setPermissionRequestHandler((_web, _permission, respond) => respond(false))
    session.defaultSession.setPermissionCheckHandler(() => false)
    const win = yield* openWindow
    yield* attach(win).pipe(
      Effect.provideService(Desktop, host(win)),
      Effect.scoped,
      Effect.provide(clientLayer(profile)),
      Effect.provide(profilePlatform)
    )
  })
)

app.setAppUserModelId('com.fuiste.bandshift')
// Delay Electron's default quit until all scoped IPC resources have closed.
app.once('window-all-closed', () => {})
Effect.runFork(
  application.pipe(
    Effect.catchCause((cause) =>
      Effect.sync(() => dialog.showErrorBox('Bandshift could not open', Cause.pretty(cause)))
    ),
    Effect.ensuring(Effect.sync(() => app.quit()))
  )
)
