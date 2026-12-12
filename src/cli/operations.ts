import * as Data from 'effect/Data'
import * as Effect from 'effect/Effect'
import * as Runtime from 'effect/Runtime'
import * as Schema from 'effect/Schema'
import { StationClient } from '../client.ts'
import { Command, type Mode, type Patch, type Plan } from '../domain.ts'
import { readBookmarks } from '../import.ts'

export class Usage extends Data.TaggedError('Usage')<{ message: string }> {}
export class ReviewRequired extends Data.TaggedError('ReviewRequired')<{
  plan: Plan
  profile: string
}> {
  readonly [Runtime.errorExitCode] = 2
  get message() {
    return (
      'Review impacts, then run bandshift apply ' +
      this.plan.id +
      ' --revision ' +
      this.plan.revision +
      ' --profile ' +
      this.profile
    )
  }
}
export const invalid = (message: string) => new Usage({ message })
const validate = Schema.decodeUnknownEffect(Command, { onExcessProperty: 'error' })

// Check even locally constructed commands before first contact with the station.
export const request = Effect.fn('Cli.request')(function* <C extends Command>(command: C) {
  yield* validate(command)
  const client = yield* StationClient
  return yield* client.request(command)
})
export const status = request({ op: 'status' })
export const output = <A>(value: A) => ({ value })
export type Result<A> = { readonly value: A; readonly review?: Plan }

export type TuningFlags = Readonly<{
  plan: boolean
  source?: string
  gain?: number | null
  direct?: boolean
  tuner?: boolean
  bw?: number
  step?: number
  squelch?: number
}>
export const tune = Effect.fn('Cli.tune')(function* (patch: Patch, options: TuningFlags) {
  const { direct, tuner, source, step, gain, bw, squelch } = options
  if (direct && tuner) return yield* invalid('Choose either --direct or --tuner')
  const config: Patch = {
    ...patch,
    ...(source !== undefined && { source }),
    ...(step !== undefined && { step }),
    ...(gain !== undefined && { gain }),
    ...(bw !== undefined && { bw }),
    ...(squelch !== undefined && { squelch }),
    ...((direct || tuner) && { direct: !!direct })
  }
  const plan = yield* request({ op: 'plan', config })
  if (options.plan) return output(plan)
  if (plan.impacts.length) return { value: plan, review: plan }
  return output(yield* request({ op: 'apply', id: plan.id, revision: plan.revision }))
})
export const replay = Effect.fn('Cli.replay')(function* (
  hz: number | undefined,
  mode: Mode | undefined,
  flags: TuningFlags
) {
  const { inputs } = yield* status
  if (!inputs.file)
    return yield* invalid('Set an input first with inputs set --file PATH [--center HZ]')
  return yield* tune({ source: 'file', hz: hz ?? inputs.fileHz, mode: mode ?? 'WFM' }, flags)
})
export const restore = Effect.fn('Cli.restore')(function* (plan: boolean) {
  const { previous } = yield* status
  if (!previous) return yield* invalid('No previous listening configuration')
  return yield* tune(previous, { plan })
})

export const recall = Effect.fn('Cli.recall')(function* (id: string, flags: TuningFlags) {
  const { journal } = yield* status
  const entry = journal.find((x) => x.id === id)
  if (!entry) return yield* invalid('Use an id from log list')
  return yield* tune({ hz: entry.hz, mode: entry.mode }, flags)
})
export const pin = Effect.fn('Cli.pin')(function* (name: string, detail: string) {
  const { hz, mode } = (yield* status).config
  return output(yield* request({ op: 'pin', name, detail, hz, mode }))
})
export const addMemory = Effect.fn('Cli.addMemory')(function* (
  label: string,
  frequency?: number,
  demodulator?: Mode
) {
  const { bank, config, revision } = yield* status
  const name = label.trim(),
    hz = frequency ?? config.hz,
    mode = demodulator ?? config.mode
  if (
    !name ||
    bank.some((x) => x.name.toLowerCase() === name.toLowerCase() || (x.hz === hz && x.mode === mode))
  )
    return yield* invalid('Empty name or duplicate memory')
  return output(yield* request({ op: 'bank', revision, bank: [...bank, { name, hz, mode }] }))
})
export const memory = Effect.fn('Cli.memory')(function* (name: string, tuning?: TuningFlags) {
  const { bank, revision } = yield* status
  const matches = bank.filter((x) => x.name === name)
  const entry = matches[0]
  if (!entry || matches.length !== 1) return yield* invalid('Use a unique name from memory list')
  if (tuning) return yield* tune({ hz: entry.hz, mode: entry.mode }, tuning)
  return output(yield* request({ op: 'bank', revision, bank: bank.filter((x) => x !== entry) }))
})
export const importMemories = Effect.fn('Cli.importMemories')(function* (file: string, merge: boolean) {
  const { bank, revision } = yield* status
  const preview = yield* readBookmarks(file, bank)
  const merged = merge ? preview.add.length : 0
  if (merged) yield* request({ op: 'bank', revision, bank: [...bank, ...preview.add] })
  return output({ ...preview, merged })
})
