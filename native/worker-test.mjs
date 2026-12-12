// node native/worker-test.mjs <worker exe> <test fixture dll>
// The test requires the dedicated fixture. Never substitute a radio driver.
import { strict as assert } from 'node:assert'
import { spawn, spawnSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { resolve, basename } from 'node:path'

const exe = resolve(process.argv[2])
const dll = resolve(process.argv[3])
assert.equal(basename(dll), 'fixture.dll')
const run = (args, status = 0, input = Buffer.alloc(0)) => {
  const child = spawnSync(exe, args, { input, maxBuffer: 16_000_000, timeout: 10000 })
  assert.equal(child.status, status, child.stderr?.toString() || child.error?.message)
  const events = child.stdout
    .toString()
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s))
  return { events, err: child.stderr.toString().trim() }
}

const raw = Buffer.alloc(480000)
for (let i = 0; i < raw.length; i++) raw[i] = (i * 57 + (i >>> 9)) & 255
const { events } = run(['--iq', '--mode', 'NFM'], 0, raw)
const frames = (type) => events.filter((e) => e.type === type)
assert.deepEqual(Buffer.concat(frames('iq').map((e) => Buffer.from(e.data, 'base64'))), raw)
assert.equal(frames('spectrum').length, 2)
assert.equal(Buffer.from(frames('spectrum')[0].bins, 'base64').length, 2048)
assert.equal(
  frames('audio').reduce((n, e) => n + Buffer.from(e.pcm, 'base64').length, 0),
  9600
)
assert.equal(run([], 1, Buffer.alloc(3)).events.at(-1).type, 'error')
assert.equal(run(['--mode', 'AM', '--bandwidth', '150000'], 1).events[0].type, 'error')

// A simulated tower at the tuned frequency must only produce a sensor event
// on the NFM weather preset. Feed complete UC8 through the process boundary.
const pulses = [Buffer.alloc(12000, 127)]
for (const byte of [0xe1, 0x23, 0x44, 0xb7, 0x09, 0xbd, 0xc5]) {
  for (let bit = 7; bit >= 0; --bit) {
    const high = (byte >> bit) & 1 ? 1920 : 1056
    pulses.push(Buffer.alloc(high, 181), Buffer.alloc(2976 - high, 127))
  }
}
const weather = Buffer.concat(pulses)
const sensors = (freq) =>
  run(['--mode', 'NFM', '--freq', freq], 0, weather).events.filter((e) => e.type === 'sensor')
assert.deepEqual(sensors('433920000'), [
  { type: 'sensor', protocol: 'AcuRite 00592TXR', id: 'A-8483', celsius: 21.3, humidity: 55 }
])
assert.deepEqual(sensors('433930000'), [])

const rtl = ['--source', 'rtl', '--dll', dll]
const soapy = ['--source', 'soapy', '--dll', dll, '--args', 'driver=fixture']
for (const [args, serial] of [
  [rtl, 'A123'],
  [soapy, 'B123']
]) {
  const listing = run([...args, '--list']).events
  assert.equal(listing.length, 1)
  assert.equal(listing[0].serial, serial)
  assert.equal(run([...args, '--serial', 'wrong'], 1).events[0].type, 'error')
}
assert.equal(run([...rtl, '--freq', '12345678'], 1).err, 'closed')
assert.equal(run(soapy, 1, Buffer.from('freq 99900000\n')).events.at(-1).type, 'error')
assert.equal(run([...soapy, '--args', 'driver=fixture,biastee=true'], 1).events[0].type, 'error')

async function control(args, gain, direct, frequency, iq) {
  const child = spawn(
    exe,
    [
      ...args,
      '--mode',
      'IQ',
      '--freq',
      String(frequency),
      '--iq',
      '--direct',
      String(direct),
      '--gain',
      '32'
    ],
    { timeout: 5000 }
  )
  const closed = once(child, 'close')
  let log = '',
    ready = false,
    tuned = false,
    stopped = false
  child.stderr.on('data', (b) => {
    log += b
  })
  const lines = createInterface({ input: child.stdout })
  try {
    for await (const line of lines) {
      const e = JSON.parse(line)
      if (e.type === 'error') assert.fail(e.message)
      if (e.type === 'ready') {
        assert.equal(e.gain, gain)
        assert.equal(e.direct, direct)
        assert.equal(e.frequency, frequency)
        ready = true
      }
      if (e.type === 'iq' && ready) {
        assert.deepEqual([...Buffer.from(e.data, 'base64').subarray(0, 2)], iq)
        child.stdin.write('freq ' + (frequency + 5000) + '\n')
        ready = false
      }
      if (e.type === 'tuned') {
        assert.equal(e.frequency, frequency + 5000)
        tuned = true
        child.stdin.write('stop\n')
        stopped = true
      }
    }
    assert.deepEqual(await closed, [0, null])
    assert.ok(tuned && stopped)
    assert.equal(log.trim(), 'closed')
  } finally {
    if (child.exitCode == null) child.kill()
  }
}

await control(rtl, 32.8, 0, 94900000, [127, 127])
await control(rtl, null, 2, 9580000, [127, 127])
await control(soapy, 32, 0, 94900000, [192, 64])
console.log(
  'ok: worker streams, replay, driver selection, gain, direct Q, readback, retune, stop, errors'
)
