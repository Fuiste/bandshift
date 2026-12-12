import { build } from 'esbuild'
import { cpSync } from 'node:fs'
await build({
  bundle: true,
  platform: 'browser',
  format: 'esm',
  target: 'es2024',
  entryPoints: ['src/ui/main.ts'],
  outfile: 'dist/ui/main.mjs',
  legalComments: 'eof',
  minifySyntax: true
})
for (const asset of ['index.html', 'ui.css', 'puget.webp'])
  cpSync('src/ui/' + asset, 'dist/ui/' + asset)
for (const asset of ['console.css', 'workspaces.css', 'graphics.js', 'plates.js', 'fonts'])
  cpSync('design/' + asset, 'dist/design/' + asset, { recursive: true })
