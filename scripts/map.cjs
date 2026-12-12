// Run node scripts/map.cjs after installing the pinned dev dependencies.
// Use Chromium's software canvas and lossless WebP encoder. The chart covers
// 1.48° longitude around 47.57 N, 122.38 W. Labels stay sharp at any zoom.
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const electron = require('electron')

if (!process.versions.electron) {
  const profile = mkdtempSync(join(require('node:os').tmpdir(), 'bandshift-map-'))
  try {
    const { status, error } = require('node:child_process').spawnSync(
      electron,
      [`--user-data-dir=${profile}`, __filename],
      { stdio: 'inherit', windowsHide: true }
    )
    if (error) throw error
    process.exitCode = status ?? 1
  } finally {
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
  }
} else {
  const { app, BrowserWindow } = electron
  app.disableHardwareAcceleration()
  app
    .whenReady()
    .then(async () => {
      const win = new BrowserWindow({
        show: false,
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          partition: 'map'
        }
      })
      await win.loadURL('about:blank')
      const source = readFileSync(join(__dirname, '../design/sound.js'), 'utf8')
      const bake = `
        ;(async () => {
          const chart = new Image()
          chart.src = sound.terrain(2560, 3584).toDataURL('image/webp', 1)
          await chart.decode()
          if (chart.naturalWidth !== 2560 || chart.naturalHeight !== 3584)
            throw Error('Expected a 2560 × 3584 chart')
          return { url: chart.src, cities: sound.cities }
        })()
      `
      const { url, cities } = await win.webContents.executeJavaScriptInIsolatedWorld(1, [
        { code: source + bake }
      ])
      const raster = Buffer.from(url.split(',')[1], 'base64')
      // Chromium can write VP8X and a color profile before the lossless payload.
      if (raster.toString('ascii', 8, 12) !== 'WEBP' || !raster.includes('VP8L'))
        throw Error('Expected lossless WebP')
      const ui = join(__dirname, '../src/ui')
      const labels = await require('prettier').format(
        '// Generated from design/sound.js by scripts/map.cjs.\nexport const cities = ' +
          JSON.stringify(cities),
        { parser: 'babel', semi: false, singleQuote: true, trailingComma: 'none' }
      )
      writeFileSync(join(ui, 'cities.mjs'), labels)
      writeFileSync(join(ui, 'puget.webp'), raster)
      console.log(`Wrote ${raster.length} bytes and ${cities.length} cities`)
      app.exit(0)
    })
    .catch((error) => {
      console.error(error)
      app.exit(1)
    })
}
