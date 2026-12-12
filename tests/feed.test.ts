import assert from 'node:assert/strict'
import { Effect, Scope, Exit } from 'effect'
import { once } from 'node:events'
import { createServer, type Socket } from 'node:net'
import { test } from 'node:test'
import { consumeSbs, parseSbs, readSbs, type FeedState } from '../src/feed.ts'

// Synthetic BaseStation reports. Column 5 is the ICAO identity, columns
// 11 through 17 are the optional observations.
function msg(kind: number, ...observations: string[]) {
  const fields = Array<string>(22).fill('')
  fields[0] = 'MSG'
  fields[1] = String(kind)
  fields[4] = 'abc123'
  fields.splice(10, observations.length, ...observations)
  return fields.join(',')
}
const position = msg(3, '', '12250', '', '', '47.001', '-122.8')
const identity = msg(1, 'TEST123 ')
const track = { hex: 'ABC123', alt: 12250, lat: 47.001, lon: -122.8 }

test('SBS sparse reports retain sign, valid zeros and paired coordinates', () => {
  assert.deepEqual(parseSbs(position), track)
  assert.deepEqual(parseSbs(identity), { hex: 'ABC123', callsign: 'TEST123' })
  assert.deepEqual(parseSbs(msg(4, '', '', '0', '0.0', '', '', '-640')), {
    hex: 'ABC123',
    speed: 0,
    track: 0,
    roc: -640
  })
  assert.deepEqual(parseSbs(msg(3, '', '0', '', '', '0', '0')), {
    hex: 'ABC123',
    alt: 0,
    lat: 0,
    lon: 0
  })
  assert.deepEqual(parseSbs(msg(3, '', '-200', '', '', 'N/A', '0')), { hex: 'ABC123', alt: -200 })
})

test('SBS rejects malformed frames and never forwards unsafe names or invalid numbers', () => {
  for (const line of [
    position.replace('MSG', 'AIR'),
    position.replace('abc123', 'nope'),
    msg(9),
    position + ',',
    position.slice(0, -1),
    msg(1, 'BAD\x1b'),
    msg(1, 'a'.repeat(1024))
  ])
    assert.equal(parseSbs(line), undefined)
  assert.deepEqual(parseSbs(msg(4, '<iframe>', '123H', '-1', '361', '91', '10', '1e99')), {
    hex: 'ABC123'
  })
  for (const endpoint of ['host', 'sbs:0', 'host:65536', 'http://host:5', 'a:b:3'])
    assert.throws(
      () =>
        Effect.runSync(
          Effect.scoped(
            consumeSbs(
              endpoint,
              () => Effect.void,
              () => {}
            )
          )
        ),
      /hostname/
    )
})

test('SBS parsing is invariant across read boundaries including CRLF', () => {
  const wire = Buffer.from(position + '\r\n' + identity + '\npartial')
  for (let i = 0; i <= wire.length; i++) {
    const a = readSbs('', wire.subarray(0, i))
    const b = readSbs(a.carry, wire.subarray(i))
    assert.deepEqual([...a.reports, ...b.reports], [track, { hex: 'ABC123', callsign: 'TEST123' }])
    assert.equal(b.carry, 'partial')
  }
  const huge = readSbs('', Buffer.alloc(200000, 88))
  assert.equal(huge.carry, null)
  assert.deepEqual(readSbs(huge.carry, Buffer.from(identity + '\n' + position + '\n')), {
    carry: '',
    reports: [track]
  })
})

test(
  'independent SBS connection reconnects cleanly and detaches on cancellation',
  { timeout: 7000 },
  async (t) => {
    let connections = 0
    const peers = new Set<Socket>()
    const server = createServer((socket) => {
      peers.add(socket)
      socket.on('close', () => peers.delete(socket))
      if (++connections === 1) socket.end(position.slice(0, 10))
      else socket.write(position.slice(10) + '\n' + identity + '\n' + position + '\n')
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    const states: FeedState[] = []
    const received: unknown[] = []
    const done = Promise.withResolvers<void>()
    const scope = Scope.makeUnsafe()
    await Effect.runPromise(
      Scope.provide(scope)(
        consumeSbs(
          '127.0.0.1:' + address.port,
          (r) => {
            received.push(r)
            done.resolve()
            return Effect.interrupt
          },
          (s) => states.push(s)
        )
      )
    )
    t.after(() => {
      Effect.runSync(Scope.close(scope, Exit.void))
      for (const socket of peers) socket.destroy()
      server.close()
    })
    await done.promise
    await Effect.runPromise(Scope.close(scope, Exit.void))
    await Promise.all([...peers].map((socket) => once(socket, 'close')))
    assert.deepEqual(received, [{ hex: 'ABC123', callsign: 'TEST123' }])
    assert.deepEqual(states, ['connecting', 'connected', 'offline', 'connecting', 'connected'])
    assert.equal(connections, 2)
  }
)
