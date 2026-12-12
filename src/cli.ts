import * as Effect from 'effect/Effect'
import * as Path from 'effect/Path'
import * as Schema from 'effect/Schema'
import * as Stdio from 'effect/Stdio'
import * as Stream from 'effect/Stream'
import * as A from 'effect/cli/Argument'
import * as C from 'effect/cli/Command'
import * as F from 'effect/cli/Flag'
import * as CliOutput from 'effect/cli/CliOutput'
import { clientLayer } from './client.ts'
import manifest from '../package.json' with { type: 'json' }
import { Mode, type Command } from './domain.ts'
import type { Snapshot } from './contract.ts'
import { profileName } from './protocol.ts'
import {
  addMemory,
  importMemories,
  invalid,
  memory,
  output,
  pin,
  recall,
  replay,
  request,
  restore,
  ReviewRequired,
  status,
  tune,
  type Result
} from './cli/operations.ts'
import { sections, watch, type Channel } from './cli/stream.ts'

const flag = (name: string) => F.Boolean(name).pipe(F.withoutNegation, F.withDefault(false))
const root = C.make('bandshift').pipe(
  C.withDescription(
    'Local radio station · tuning, recording, flight tracking and signal analysis. Frequencies and filter widths are integer Hz.'
  ),
  C.withSharedFlags({
    profile: F.String('profile').pipe(
      F.mapTryCatch(profileName, String),
      F.withDefault('home'),
      F.withDescription('Local station profile')
    ),
    json: flag('json').pipe(F.withDescription('Compact JSON replies and machine-readable errors'))
  })
)
const preview = flag('plan').pipe(
  F.withDescription('Return a plan without retuning. Conflicts otherwise exit with code 2.')
)
const mode = F.String('mode').pipe(
  F.mapTryCatch(
    (x: string) => Schema.decodeUnknownSync(Mode)(x.toUpperCase()),
    () => 'Unknown demodulator'
  ),
  F.withDefault(undefined),
  F.withDescription('wfm, nfm, am, usb, lsb or cw')
)
const source = F.String('source').pipe(
  F.withDefault(undefined),
  F.withDescription('Receiver id from sources list')
)
const gain = F.String('gain').pipe(
  F.withSchema(Schema.Union([Schema.FiniteFromString, Schema.Literal('auto')])),
  F.map((x) => (x === 'auto' ? null : x)),
  F.withDefault(undefined)
)
const optionalHz = (name: string) => F.Int(name).pipe(F.withDefault(undefined))
const receive = {
  plan: preview,
  gain,
  step: optionalHz('step'),
  bw: optionalHz('bw'),
  squelch: optionalHz('squelch'),
  direct: flag('direct'),
  tuner: flag('tuner')
}
const tuning = { ...receive, source }
const decoder = { plan: preview, source, gain }
const optionalFrequency = A.Int('hz').pipe(A.withDefault(undefined))
const limit = F.Int('limit').pipe(F.withDefault(Number.MAX_SAFE_INTEGER))
const groups = {
  station: 'Inspect, watch or shut down a local station',
  sources: 'Discover receivers and replay sources',
  config: 'Show tuning, input and map settings',
  jobs: 'List active reception and recording work',
  flights: 'Track aircraft on 1090 MHz',
  ais: 'Track vessels on both AIS channels',
  sensors: 'Read decoded sensor reports',
  signal: 'Inspect signal measurements',
  spectrum: 'Watch FFT frames',
  audio: 'Pipe raw signed 16-bit LE 48 kHz mono to stdout',
  hunt: 'Find and watch bursts across a passband',
  inputs: 'Configure file, network, SoapySDR and SBS inputs',
  record: 'Capture audio or I/Q and list recordings',
  log: 'Pin and recall entries in the journal',
  memory: 'Manage saved channels and import SDR++ bookmarks'
}
const group = <N extends keyof typeof groups, const T extends readonly C.Command.SubcommandEntry[]>(
  name: N,
  ...commands: T
) => C.make(name).pipe(C.withDescription(groups[name]), C.withSubcommands(commands))

const inputs = Effect.fn('Cli.inputs')(function* ({
  file,
  tcp,
  sbs,
  soapy,
  center
}: {
  file?: string
  tcp?: string
  sbs?: string
  soapy?: string
  center?: number
}) {
  if (!file && !tcp && !sbs && !soapy) return yield* invalid('Choose --tcp, --soapy, --file or --sbs')
  if (center !== undefined && !file) return yield* invalid('--center needs --file')
  if (file && center === undefined && !/\.sigmf-data$/i.test(file))
    return yield* invalid('Raw I/Q needs --center HZ')
  const path = yield* Path.Path
  return output(
    yield* request({
      op: 'inputs',
      ...(tcp && { tcp }),
      ...(sbs && { sbs: sbs === 'off' ? '' : sbs }),
      ...(soapy && { soapy }),
      ...(file && { file: path.resolve(file) }),
      ...(center !== undefined && { fileHz: center })
    })
  )
})

export const makeCli = (connect: typeof clientLayer = clientLayer) => {
  const run = <A, E, R>(action: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const { profile } = yield* root
      return yield* action.pipe(Effect.provide(connect(profile)))
    })
  const print = <E, R>(action: Effect.Effect<Result<unknown>, E, R>) =>
    run(
      Effect.gen(function* () {
        const { profile, json } = yield* root
        const { value, review } = yield* action
        const io = yield* Stdio.Stdio
        yield* Stream.make(JSON.stringify(value, null, json ? 0 : 2) + '\n').pipe(
          Stream.run(io.stdout())
        )
        if (review) return yield* new ReviewRequired({ plan: review, profile })
      })
    )
  const send = (command: Command) => print(Effect.map(request(command), output))
  const show = <A>(project: (state: Snapshot) => A) =>
    print(Effect.map(status, (s) => output(project(s))))
  const stream = (channel: Channel, n: number) =>
    run(Effect.flatMap(root, ({ json }) => watch(channel, n, json)))
  const observe = (channel: Channel) =>
    C.make('watch', { limit, ndjson: flag('ndjson') }, (o) => stream(channel, o.limit))
  const list = (channel: keyof typeof sections) =>
    C.make('list', {}, () => show((s) => s[sections[channel]]))
  const simple = <N extends string>(name: N, op: 'status' | 'shutdown' | 'stop' | 'clip') =>
    C.make(name, {}, () => send({ op }))
  const shutdown = simple('shutdown', 'shutdown').pipe(
      C.withDescription('Stop the station and release its devices')
    ),
    snapshot = simple('status', 'status').pipe(C.withDescription('Read the current station snapshot'))
  const commands = root.pipe(
    C.withSubcommands([
      C.make('serve', {}, () =>
        Effect.gen(function* () {
          const { profile } = yield* root
          const { serve } = yield* Effect.promise(() => import('./server.ts'))
          yield* serve(profile)
        })
      ).pipe(C.withDescription('Own the receiver in the foreground')),
      snapshot,
      shutdown,
      simple('stop', 'stop').pipe(C.withDescription('Stop reception and recording')),
      simple('clip', 'clip').pipe(C.withDescription('Save the recent audio buffer')),
      group('station', snapshot, shutdown, observe('station')),
      group(
        'sources',
        C.make('list', {}, () =>
          print(Effect.map(request({ op: 'sources' }), (s) => output(s.sources)))
        )
      ),
      group(
        'config',
        C.make('show', {}, () => show(({ config, inputs, center }) => ({ config, inputs, center })))
      ),
      group(
        'jobs',
        C.make('list', {}, () =>
          show(({ running, config, recording, device }) => ({ running, config, recording, device }))
        )
      ),
      C.make('events', { after: F.Int('after').pipe(F.withDefault(0)) }, ({ after }) =>
        send({ op: 'events', after })
      ),
      C.make('start', tuning, (o) => print(tune({}, o))).pipe(
        C.withDescription('Resume the configured receiver')
      ),
      C.make('tune', { hz: A.Int('hz'), mode, ...tuning }, (o) =>
        print(tune({ job: 'listen', hz: o.hz, ...(o.mode && { mode: o.mode }) }, o))
      ).pipe(
        C.withDescription('Tune a listening channel in Hz. Use --plan to inspect changes.'),
        C.withExamples([{ command: 'bandshift tune 94900000 --mode wfm --source demo' }])
      ),
      C.make('apply', { id: A.String('id'), revision: F.Int('revision') }, ({ id, revision }) =>
        send({ op: 'apply', id, revision })
      ),
      C.make('return', { plan: preview }, (o) => print(restore(o.plan))),
      C.make('replay', { hz: optionalFrequency, mode, ...receive }, (o) =>
        print(replay(o.hz, o.mode, o))
      ),
      C.make('center', { lat: A.Finite('lat'), lon: A.Finite('lon') }, ({ lat, lon }) =>
        send({ op: 'center', lat, lon })
      ),
      group(
        'flights',
        list('flights'),
        observe('flights'),
        C.make('start', decoder, (o) => print(tune({ job: 'adsb' }, o)))
      ),
      group(
        'ais',
        list('ais'),
        observe('ais'),
        C.make('start', decoder, (o) => print(tune({ job: 'listen', mode: 'NFM', hz: 162000000 }, o)))
      ),
      group('sensors', list('sensors'), observe('sensors')),
      group('signal', list('signal'), observe('signal')),
      group('spectrum', observe('spectrum')),
      group(
        'audio',
        C.make('pipe', { limit }, (o) => stream('audio', o.limit))
      ),
      group(
        'hunt',
        list('hunt'),
        observe('hunt'),
        C.make('start', { ...decoder, center: optionalHz('center'), span: optionalHz('span') }, (o) =>
          print(
            tune(
              {
                job: 'hunt',
                ...(o.center !== undefined && { hz: o.center }),
                ...(o.span !== undefined && { bw: o.span })
              },
              o
            )
          )
        )
      ),
      group(
        'inputs',
        C.make(
          'set',
          {
            file: F.String('file').pipe(F.withDefault(undefined)),
            center: optionalHz('center'),
            tcp: F.String('tcp').pipe(F.withDefault(undefined)),
            soapy: F.String('soapy').pipe(F.withDefault(undefined)),
            sbs: F.String('sbs').pipe(F.withDefault(undefined))
          },
          (o) => print(inputs(o))
        )
      ),
      group(
        'record',
        C.make('list', {}, () => show((s) => s.journal.filter((e) => !!e.file))),
        ...(['audio', 'iq', 'stop'] as const).map((kind) =>
          C.make(kind, {}, () => send({ op: 'record', kind }))
        )
      ),
      group(
        'log',
        C.make('list', {}, () => show((s) => s.journal)),
        C.make(
          'pin',
          { name: A.String('name'), detail: F.String('detail').pipe(F.withDefault('')) },
          (o) => print(pin(o.name, o.detail))
        ),
        C.make('recall', { id: A.String('id'), ...tuning }, (o) => print(recall(o.id, o)))
      ),
      group(
        'memory',
        C.make('list', {}, () => show((s) => s.bank)),
        C.make('add', { name: A.String('name'), hz: optionalFrequency, mode }, (o) =>
          print(addMemory(o.name, o.hz, o.mode))
        ),
        C.make('remove', { name: A.String('name') }, (o) => print(memory(o.name))),
        C.make('tune', { name: A.String('name'), ...tuning }, (o) => print(memory(o.name, o))),
        C.make('import', { file: A.String('path'), merge: flag('merge') }, (o) =>
          print(importMemories(o.file, o.merge))
        ).pipe(C.withDescription('Preview SDR++ bookmarks. --merge commits new memories.'))
      )
    ])
  )
  const execute = C.runWith(commands, { version: manifest.version })
  return (args: readonly string[]) =>
    execute(args[0] === 'help' ? ['--help', ...args.slice(1)] : args).pipe(
      Effect.provideService(CliOutput.Presenter, {
        present: (event) =>
          event._tag === 'InvalidInvocation' ? Effect.void : CliOutput.defaultPresenter.present(event)
      })
    )
}
export const run = makeCli()
