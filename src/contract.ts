import { Effect, Schema as S } from 'effect'
import { Change, Plan, Sensor, State, Vessel, type Command } from './domain.ts'
import type { Sample } from './signal.ts'

// The same schema guards station replies and the status frames in the binary stream.
export const Snapshot = S.Struct({
  ...State.fields,
  feed: S.Literals(['off', 'connecting', 'connected', 'offline']),
  vessels: S.Array(Vessel),
  sensors: S.Array(Sensor),
  receipt: S.optional(S.Int)
})
export type Snapshot = typeof Snapshot.Type
export const EventsPage = S.Struct({
  revision: S.Int,
  next: S.Int,
  hasMore: S.Boolean,
  gap: S.Boolean,
  events: S.Array(S.Struct({ seq: S.Int, at: S.String, kind: S.String, patch: Change }))
})
export type EventsPage = typeof EventsPage.Type
export const Control = S.Union([
  S.Struct({ type: S.Literal('status'), state: Snapshot }),
  S.Struct({ type: S.Literal('error'), message: S.String })
])
export type Control = typeof Control.Type
export type StationEvent = Control | Extract<Sample, { type: 'audio' | 'spectrum' }>
export const decodeControl = S.decodeUnknownSync(Control)

export type Reply<C extends Command> = C extends { op: 'plan' }
  ? Plan
  : C extends { op: 'events' }
    ? EventsPage
    : Snapshot

const readPlan = S.decodeUnknownEffect(Plan)
const readEvents = S.decodeUnknownEffect(EventsPage)
const readSnapshot = S.decodeUnknownEffect(Snapshot)
export function decodeReplyEffect<C extends Command>(
  command: C,
  input: unknown
): Effect.Effect<Reply<C>, S.SchemaError>
export function decodeReplyEffect(
  command: Command,
  input: unknown
): Effect.Effect<Reply<Command>, S.SchemaError> {
  switch (command.op) {
    case 'plan':
      return readPlan(input)
    case 'events':
      return readEvents(input)
    default:
      return readSnapshot(input)
  }
}
export function decodeReply<C extends Command>(command: C, input: unknown): Reply<C> {
  return Effect.runSync(decodeReplyEffect(command, input))
}
