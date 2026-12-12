import * as Effect from 'effect/Effect'
import * as Predicate from 'effect/Predicate'
import * as Stdio from 'effect/Stdio'
import * as Stream from 'effect/Stream'
import { StationClient } from '../client.ts'
import type { StationEvent } from '../contract.ts'
import { invalid } from './operations.ts'

export const sections = {
  flights: 'flights',
  ais: 'vessels',
  sensors: 'sensors',
  signal: 'bursts',
  hunt: 'bursts'
} as const
export type Channel = keyof typeof sections | 'spectrum' | 'station' | 'audio'

export function project(channel: Channel, event: Exclude<StationEvent, { type: 'error' }>) {
  switch (event.type) {
    case 'audio':
      return channel === 'audio' ? event.pcm : undefined
    case 'spectrum':
      return channel === 'spectrum' ? { peak: event.peak, bins: Array.from(event.bins) } : undefined
    case 'status':
      return channel === 'station'
        ? event.state
        : channel === 'audio' || channel === 'spectrum'
          ? undefined
          : event.state[sections[channel]]
  }
}
// Demand flows backwards from stdout. take counts only messages for this channel,
// and terminates the subscription even if the receiver keeps streaming forever.
export const watch = Effect.fn('Cli.watch')(function* (channel: Channel, limit: number, json: boolean) {
  const io = yield* Stdio.Stdio
  if (channel === 'audio' && (json || (yield* io.stdoutIsTerminal)))
    return yield* invalid('Pipe raw PCM to a file or player')
  if (!Number.isSafeInteger(limit) || limit < 1) return yield* invalid('Use a positive integer limit')
  const client = yield* StationClient
  yield* client.events.pipe(
    Stream.mapEffect((e) =>
      e.type === 'error' ? Effect.fail(invalid(e.message)) : Effect.succeed(project(channel, e))
    ),
    Stream.filter(Predicate.isNotUndefined),
    Stream.take(limit),
    Stream.map((data) => (data instanceof Uint8Array ? data : JSON.stringify(data) + '\n')),
    Stream.run(io.stdout())
  )
})
