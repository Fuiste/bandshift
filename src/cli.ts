import * as Effect from 'effect/Effect'
import * as Path from 'effect/Path'
import * as Schema from 'effect/Schema'
import * as Stdio from 'effect/Stdio'
import * as Stream from 'effect/Stream'
import * as Argument from 'effect/cli/Argument'
import * as CliCommand from 'effect/cli/Command'
import * as Flag from 'effect/cli/Flag'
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

const flag = (name: string) => Flag.Boolean(name).pipe(Flag.withoutNegation, Flag.withDefault(false))
const root = CliCommand.make('bandshift').pipe(
  CliCommand.withDescription(
    'Local radio station · tuning, recording, flight tracking and signal analysis. Frequencies and filter widths are integer Hz.'
  ),
  CliCommand.withSharedFlags({
    profile: Flag.String('profile').pipe(
      Flag.mapTryCatch(profileName, String),
      Flag.withDefault('home'),
      Flag.withDescription('Local station profile')
    ),
    json: flag('json').pipe(Flag.withDescription('Compact JSON replies and machine-readable errors'))
  })
)
const preview = flag('plan').pipe(
  Flag.withDescription('Return a plan without retuning. Conflicts otherwise exit with code 2.')
)
const mode = Flag.String('mode').pipe(
  Flag.mapTryCatch(
    (x: string) => Schema.decodeUnknownSync(Mode)(x.toUpperCase()),
    () => 'Unknown demodulator'
  ),
  Flag.withDefault(undefined),
  Flag.withDescription('wfm, nfm, am, usb, lsb or cw')
)
const source = Flag.String('source').pipe(
  Flag.withDefault(undefined),
  Flag.withDescription('Receiver id from sources list')
)
const gain = Flag.String('gain').pipe(
  Flag.withSchema(Schema.Union([Schema.FiniteFromString, Schema.Literal('auto')])),
  Flag.map((x) => (x === 'auto' ? null : x)),
  Flag.withDefault(undefined)
)
const optionalHz = (name: string) => Flag.Int(name).pipe(Flag.withDefault(undefined))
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
const optionalFrequency = Argument.Int('hz').pipe(Argument.withDefault(undefined))
const limit = Flag.Int('limit').pipe(Flag.withDefault(Number.MAX_SAFE_INTEGER))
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
const group = <
  N extends keyof typeof groups,
  const T extends readonly CliCommand.Command.SubcommandEntry[]
>(
  name: N,
  ...commands: T
) =>
  CliCommand.make(name).pipe(
    CliCommand.withDescription(groups[name]),
    CliCommand.withSubcommands(commands)
  )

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
    CliCommand.make('watch', { limit, ndjson: flag('ndjson') }, (o) => stream(channel, o.limit))
  const list = (channel: keyof typeof sections) =>
    CliCommand.make('list', {}, () => show((s) => s[sections[channel]]))
  const simple = <N extends string>(name: N, op: 'status' | 'shutdown' | 'stop' | 'clip') =>
    CliCommand.make(name, {}, () => send({ op }))
  const shutdown = simple('shutdown', 'shutdown').pipe(
      CliCommand.withDescription('Stop the station and release its devices')
    ),
    snapshot = simple('status', 'status').pipe(
      CliCommand.withDescription('Read the current station snapshot')
    )
  const commands = root.pipe(
    CliCommand.withSubcommands([
      CliCommand.make('serve', {}, () =>
        Effect.gen(function* () {
          const { profile } = yield* root
          const { serve } = yield* Effect.promise(() => import('./server.ts'))
          yield* serve(profile)
        })
      ).pipe(CliCommand.withDescription('Own the receiver in the foreground')),
      snapshot,
      shutdown,
      simple('stop', 'stop').pipe(CliCommand.withDescription('Stop reception and recording')),
      simple('clip', 'clip').pipe(CliCommand.withDescription('Save the recent audio buffer')),
      group('station', snapshot, shutdown, observe('station')),
      group(
        'sources',
        CliCommand.make('list', {}, () =>
          print(Effect.map(request({ op: 'sources' }), (s) => output(s.sources)))
        )
      ),
      group(
        'config',
        CliCommand.make('show', {}, () =>
          show(({ config, inputs, center }) => ({ config, inputs, center }))
        )
      ),
      group(
        'jobs',
        CliCommand.make('list', {}, () =>
          show(({ running, config, recording, device }) => ({ running, config, recording, device }))
        )
      ),
      CliCommand.make('events', { after: Flag.Int('after').pipe(Flag.withDefault(0)) }, ({ after }) =>
        send({ op: 'events', after })
      ).pipe(CliCommand.withDescription('Read station changes after a journal sequence')),
      CliCommand.make('start', tuning, (o) => print(tune({}, o))).pipe(
        CliCommand.withDescription('Resume the configured receiver')
      ),
      CliCommand.make('tune', { hz: Argument.Int('hz'), mode, ...tuning }, (o) =>
        print(tune({ job: 'listen', hz: o.hz, ...(o.mode && { mode: o.mode }) }, o))
      ).pipe(
        CliCommand.withDescription('Tune a listening channel in Hz. Use --plan to inspect changes.'),
        CliCommand.withExamples([{ command: 'bandshift tune 94900000 --mode wfm --source demo' }])
      ),
      CliCommand.make(
        'apply',
        { id: Argument.String('id'), revision: Flag.Int('revision') },
        ({ id, revision }) => send({ op: 'apply', id, revision })
      ).pipe(CliCommand.withDescription('Apply a reviewed plan at its original revision')),
      CliCommand.make('return', { plan: preview }, (o) => print(restore(o.plan))).pipe(
        CliCommand.withDescription('Restore the previous listening configuration')
      ),
      CliCommand.make('replay', { hz: optionalFrequency, mode, ...receive }, (o) =>
        print(replay(o.hz, o.mode, o))
      ).pipe(CliCommand.withDescription('Play the configured I/Q file once')),
      CliCommand.make(
        'center',
        { lat: Argument.Finite('lat'), lon: Argument.Finite('lon') },
        ({ lat, lon }) => send({ op: 'center', lat, lon })
      ).pipe(CliCommand.withDescription('Set the flight map origin in decimal degrees')),
      group(
        'flights',
        list('flights'),
        observe('flights'),
        CliCommand.make('start', decoder, (o) => print(tune({ job: 'adsb' }, o)))
      ),
      group(
        'ais',
        list('ais'),
        observe('ais'),
        CliCommand.make('start', decoder, (o) =>
          print(tune({ job: 'listen', mode: 'NFM', hz: 162000000 }, o))
        )
      ),
      group('sensors', list('sensors'), observe('sensors')),
      group('signal', list('signal'), observe('signal')),
      group('spectrum', observe('spectrum')),
      group(
        'audio',
        CliCommand.make('pipe', { limit }, (o) => stream('audio', o.limit))
      ),
      group(
        'hunt',
        list('hunt'),
        observe('hunt'),
        CliCommand.make(
          'start',
          { ...decoder, center: optionalHz('center'), span: optionalHz('span') },
          (o) =>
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
        CliCommand.make(
          'set',
          {
            file: Flag.String('file').pipe(Flag.withDefault(undefined)),
            center: optionalHz('center'),
            tcp: Flag.String('tcp').pipe(Flag.withDefault(undefined)),
            soapy: Flag.String('soapy').pipe(Flag.withDefault(undefined)),
            sbs: Flag.String('sbs').pipe(Flag.withDefault(undefined))
          },
          (o) => print(inputs(o))
        )
      ),
      group(
        'record',
        CliCommand.make('list', {}, () => show((s) => s.journal.filter((e) => !!e.file))),
        ...(['audio', 'iq', 'stop'] as const).map((kind) =>
          CliCommand.make(kind, {}, () => send({ op: 'record', kind }))
        )
      ),
      group(
        'log',
        CliCommand.make('list', {}, () => show((s) => s.journal)),
        CliCommand.make(
          'pin',
          { name: Argument.String('name'), detail: Flag.String('detail').pipe(Flag.withDefault('')) },
          (o) => print(pin(o.name, o.detail))
        ),
        CliCommand.make('recall', { id: Argument.String('id'), ...tuning }, (o) =>
          print(recall(o.id, o))
        )
      ),
      group(
        'memory',
        CliCommand.make('list', {}, () => show((s) => s.bank)),
        CliCommand.make('add', { name: Argument.String('name'), hz: optionalFrequency, mode }, (o) =>
          print(addMemory(o.name, o.hz, o.mode))
        ),
        CliCommand.make('remove', { name: Argument.String('name') }, (o) => print(memory(o.name))),
        CliCommand.make('tune', { name: Argument.String('name'), ...tuning }, (o) =>
          print(memory(o.name, o))
        ),
        CliCommand.make('import', { file: Argument.String('path'), merge: flag('merge') }, (o) =>
          print(importMemories(o.file, o.merge))
        ).pipe(CliCommand.withDescription('Preview SDR++ bookmarks. --merge commits new memories.'))
      )
    ])
  )
  const execute = CliCommand.runWith(commands, { version: manifest.version })
  return (args: readonly string[]) =>
    execute(args[0] === 'help' ? ['--help', ...args.slice(1)] : args).pipe(
      Effect.provideService(CliOutput.Presenter, {
        present: (event) =>
          event._tag === 'InvalidInvocation' ? Effect.void : CliOutput.defaultPresenter.present(event)
      })
    )
}
export const run = makeCli()
