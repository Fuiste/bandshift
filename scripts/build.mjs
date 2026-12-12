import { createRequire } from 'node:module'
import { build } from 'esbuild'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
// Resolve Electron before electron-builder consumes its local distribution.
createRequire(import.meta.url)('electron')
mkdirSync('dist', { recursive: true })
const options = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  external: ['electron'],
  outdir: 'dist',
  outExtension: { '.js': '.cjs' },
  legalComments: 'eof',
  minifySyntax: true
}
await build({
  ...options,
  entryPoints: {
    main: 'src/main.ts',
    preload: 'src/preload.ts',
    cli: 'src/terminal.ts',
    daemon: 'src/daemon.ts'
  }
})
await import('./renderer.mjs')
const licenses = [
  'effect',
  '@effect/platform-node',
  '@effect/platform-node-shared',
  'ws',
  'electron'
].map((p) => p + '\n' + readFileSync('node_modules/' + p + '/LICENSE', 'utf8'))
licenses.push(readFileSync('node_modules/effect/THIRD_PARTY_NOTICES.md', 'utf8'))
writeFileSync('dist/licenses.txt', licenses.join('\n\n'))
