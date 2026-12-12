import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const source = join(root, 'native')
const scratch = join(source, '.build')
const dist = join(root, 'dist', 'bin')
const zig = process.env.ZIG || 'zig'
const tests = process.argv.includes('--test')
if (process.env.ZIG && !isAbsolute(zig))
  throw Error('ZIG must be an absolute path to the Zig executable.')
if (tests && process.platform !== 'win32') throw Error('Native tests run on Windows x64.')
mkdirSync(scratch, { recursive: true })
mkdirSync(dist, { recursive: true })

const env = {
  ...process.env,
  TEMP: scratch,
  TMP: scratch,
  TMPDIR: scratch,
  ZIG_LOCAL_CACHE_DIR: join(scratch, 'local'),
  ZIG_GLOBAL_CACHE_DIR: join(scratch, 'global')
}
const options = { cwd: scratch, env, windowsHide: true }
const version = execFileSync(zig, ['version'], options).toString().trim()
if (version !== '0.13.0') throw Error('Expected Zig 0.13.0, found ' + version)

function run(tool, args) {
  execFileSync(tool, args, { ...options, stdio: 'inherit' })
}

function build(input, output, flags = []) {
  const lang = input.endsWith('.cpp') ? ['c++', '-std=c++17'] : ['cc', '-std=c11']
  run(zig, [
    ...lang,
    '-target',
    'x86_64-windows-gnu',
    '-mcpu=baseline',
    '-O3',
    '-DNDEBUG',
    '-s',
    ...flags,
    join(source, input),
    '-o',
    output
  ])
}

const worker = 'bandshift-dsp.exe'
build('main.cpp', worker, ['-municode'])
// Zig 0.13's Windows linker inserts a wall-clock timestamp. Normalize that
// single PE/COFF field in this unsigned, stripped executable before packaging.
const binary = readFileSync(join(scratch, worker))
const pe = binary.readUInt32LE(0x3c)
if (binary.readUInt32LE(pe) !== 0x4550 || binary.readUInt16LE(pe + 4) !== 0x8664)
  throw Error('Unexpected worker format')
binary.writeUInt32LE(0, pe + 8)
writeFileSync(join(dist, worker), binary)
console.log('Built dist/bin/' + worker)

if (tests) {
  for (const name of ['dsp_test', 'adsb-test', 'ais-test', 'weather-test']) {
    build(name + '.cpp', name + '.exe')
    run(join(scratch, name + '.exe'), [])
  }
  build('fixture.c', 'fixture.dll', ['-shared'])
  run(process.execPath, [
    join(source, 'worker-test.mjs'),
    join(dist, worker),
    join(scratch, 'fixture.dll')
  ])
}
