import { run } from './cli.ts'
process.stdout.on('error', (error) => {
  if ((error as NodeJS.ErrnoException).code === 'EPIPE') process.exit(0)
  throw error
})
void run(process.argv.slice(2)).catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  process.stderr.write(
    (process.argv.includes('--json') || process.argv.includes('--ndjson')
      ? JSON.stringify({ error: message })
      : message) + '\n'
  )
  process.exitCode = 1
})
