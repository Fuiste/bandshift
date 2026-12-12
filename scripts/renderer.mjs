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
// The vector index is deliberately separate from the interactive renderer.
await build({
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'es2024',
  entryPoints: ['src/ui/atlas-worker.ts'],
  outfile: 'dist/ui/atlas.js',
  loader: { '.atlas': 'binary', '.relief': 'binary' },
  minifySyntax: true,
  legalComments: 'eof'
})
for (const asset of ['index.html', 'ui.css', 'puget.webp'])
  cpSync('src/ui/' + asset, 'dist/ui/' + asset)
for (const asset of ['console.css', 'workspaces.css', 'graphics.js', 'plates.js', 'fonts'])
  cpSync('design/' + asset, 'dist/design/' + asset, { recursive: true })
