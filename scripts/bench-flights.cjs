// Run using pnpm run bench:flights. Measures the actual renderer with a simulated feed.
const { app, BrowserWindow, ipcMain } = require('electron')
const { join } = require('node:path')
const { mkdtempSync, rmSync } = require('node:fs')
const dir = mkdtempSync(join(app.getPath('temp'), 'bandshift-benchmark-'))
app.setPath('userData', dir)
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.commandLine.appendSwitch('disable-renderer-backgrounding')
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')
app.on('quit', () => {
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    /* Chromium can still hold cache files at process exit. */
  }
})
async function measure() {
  const next = () => new Promise((resolve) => requestAnimationFrame(() => resolve(performance.now())))
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const find = (q) => document.querySelector(q)
  const zoom = (dir) => find('[data-a="mapZoom"][data-v="' + dir + '"]').click()
  const condition = (ok, message) => {
    if (!ok) throw Error(message)
  }
  const stats = (frames) => {
    const gaps = frames
      .slice(1)
      .map((v, i) => v - frames[i])
      .sort((x, y) => x - y)
    const nth = (q) => +gaps[Math.floor((gaps.length - 1) * q)].toFixed(1)
    return {
      frames: gaps.length,
      fps: +((1000 * gaps.length) / (frames.at(-1) - frames[0])).toFixed(1),
      p50: nth(0.5),
      p95: nth(0.95),
      max: nth(1),
      over25: gaps.filter((d) => d > 25).length
    }
  }
  async function exercise(n, step) {
    const frames = [await next()]
    for (let i = 0; i < n; i++) {
      step(i)
      frames.push(await next())
    }
    return stats(frames)
  }
  await document.fonts.ready
  await wait(350)
  condition(find('#sound') && find('.contact'), 'flight screen missing')
  const width = innerWidth,
    height = innerHeight
  const header = find('header'),
    canvas = find('#sound'),
    contact = find('.contact')
  await find('.terrain')?.decode()
  const idle = await exercise(18, () => {})

  const zooming = await exercise(120, (i) => {
    if (i % 15 === 0) zoom([2, 2, 0.5, 0.5, 0.5, 0.5, 2, 2][i / 15])
  })

  const sizes = new Set()
  let stale = 0
  const resize = await exercise(96, (i) => {
    const box = find('.map').getBoundingClientRect()
    const w = box.width
    sizes.add(w)
    const marker = find('.contact').getBoundingClientRect()
    const x = marker.left + marker.width / 2 - box.left
    if (
      Math.abs(x - w * (0.5 + 0.04 / 1.48)) > 1 ||
      find('#sound').width + 1 < w * Math.min(devicePixelRatio, 2)
    )
      stale++
    const t = Math.sin((i * Math.PI) / 95)
    window.fixture.resize(width - Math.round(320 * t), height - Math.round(150 * t))
  })
  await wait(250)
  condition(sizes.size > 6, 'too few resizes')

  const retained =
    header === find('header') && canvas === find('#sound') && contact === find('.contact')
  window.fixture.tracks(100, 0)
  await wait(250)
  const dense = await exercise(120, (i) => {
    if (i % 20 === 0) zoom(i % 40 ? 0.5 : 2)
    if (i % 30 === 10) window.fixture.tracks(100, i)
  })
  await wait(300)
  condition(document.querySelectorAll('.contact').length === 100, 'lost targets')
  const chosen = find('.list .item:nth-child(3)')
  chosen.click()
  await next()
  condition(find('.tracked')?.dataset.v === chosen.dataset.v, 'selection lost')
  condition(retained && canvas === find('#sound'), 'the flight viewport was remounted')
  condition(stale === 0, 'canvas lagged during resize')
  condition(chosen === find('.list .item:nth-child(3)'), 'list selection replaced a live row')
  const list = find('.list')
  list.scrollTop = 180
  chosen.focus({ preventScroll: true })
  const position = list.scrollTop
  window.fixture.tracks(100, 120)
  await next()
  condition(
    document.activeElement === chosen && list.scrollTop === position,
    'live update moved focus or scroll'
  )
  const terrain = find('.terrain')
  const before = terrain.getBoundingClientRect().width
  canvas.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -240, cancelable: true }))
  await wait(350)
  condition(
    Math.abs(terrain.getBoundingClientRect().width / before - 2) < 0.01,
    'wheel zoom lost scale'
  )
  window.fixture.tracks(0, 125)
  await next()
  condition(!find('.contact') && !find('.list .item'), 'expired targets remained on screen')
  window.fixture.tracks(8, 130)
  await next()
  condition(find('.tracked') && find('.selected'), 'returning aircraft missing')
  const results = {
    width,
    height,
    dpr: devicePixelRatio,
    idle,
    zooming,
    resize,
    sizes: sizes.size,
    stale,
    retained,
    dense
  }
  return results
}
app
  .whenReady()
  .then(async () => {
    const win = new BrowserWindow({
      width: 1440,
      height: 900,
      useContentSize: true,
      show: false,
      autoHideMenuBar: true,
      webPreferences: {
        offscreen: true,
        preload: join(__dirname, 'flight-preload.cjs'),
        backgroundThrottling: false,
        contextIsolation: true,
        sandbox: true
      }
    })
    win.setMenu(null)
    win.webContents.setFrameRate(60)
    win.webContents.on('paint', () => {})
    ipcMain.on('resize', (_, w, h) => win.setContentSize(w, h))
    win.webContents.on('console-message', (d) => {
      console.log(d.message)
    })
    setTimeout(() => {
      console.error('benchmark timeout')
      app.exit(2)
    }, 90_000)
    await win.loadFile(join(__dirname, '../dist/ui/index.html'))
    const result = await win.webContents.executeJavaScript('(' + measure.toString() + ')()')
    console.log(JSON.stringify(result, null, 2))
    app.exit(0)
  })
  .catch((error) => {
    console.error(error)
    app.exit(1)
  })
