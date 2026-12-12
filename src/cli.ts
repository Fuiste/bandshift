import { resolve } from 'node:path'
import { readFile, stat } from 'node:fs/promises'
import { request, subscribe, type StationEvent } from './client.ts'
import { parseCommand, type Command, type Plan } from './domain.ts'
import { previewBookmarks } from './import.ts'
import { profileName } from './protocol.ts'

const help = [
  'bandshift <command> [--profile home] [--json]',
  '',
  '  serve                       run a foreground station',
  '  status | sources list | jobs list | config show | events [--after N]',
  '  start | tune HZ [--mode wfm|nfm|am|usb|lsb|cw] | return',
  '  flights start | hunt start [--center HZ] [--span HZ] | ais start',
  '  replay [HZ] [--mode MODE]   use the configured UC8 or SigMF file',
  '  apply ID --revision N       apply the reviewed plan',
  '  stop | station shutdown     release the receiver or shut down the station',
  '  inputs set --tcp HOST:PORT | --soapy ARGS | --file PATH [--center HZ]',
  '  inputs set --sbs HOST:PORT|off  follow a separate BaseStation flight feed',
  '  center LAT LON              set the map center',
  '  record audio|iq|stop|list | clip | log list | log pin NAME [--detail TEXT]',
  '  memory list | memory add NAME [HZ] [--mode MODE] | memory remove NAME',
  '  memory tune NAME [--plan]   recall a stored frequency and mode',
  '  memory import PATH [--merge]  preview SDR++ bookmarks, or merge new entries',
  '  log recall ID [--plan]      retune to a logbook entry',
  '  flights|hunt|ais|sensors list',
  '  station|flights|hunt|signal|ais|sensors|spectrum watch [--ndjson] [--limit N]',
  '  audio pipe [--limit N]      raw 48 kHz mono signed 16-bit LE to stdout',
  '',
  'receiver options use integer hertz for frequencies and widths',
  '  --plan --source ID --gain auto|DB --bw HZ --step HZ --squelch DB --direct|--tuner',
  '  use source ids from sources list, for example rtl:0 or demo',
  '  a conflict prints the plan and returns exit code 2. use apply after review.',
  '  ctrl-c detaches a watch. for raw UC8, set the file center explicitly.'
].join('\n')

type Snapshot = Extract<StationEvent, { type: 'status' }>['state']
type Send = (command: Command) => Promise<unknown>
const binary = new Set(['plan', 'direct', 'tuner', 'json', 'ndjson', 'merge'])
const numeric = (value: string) => {
  if (!/^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(value) || !Number.isFinite(+value))
    throw Error('Expected a number, got ' + JSON.stringify(value))
  return +value
}

// Keep option validation ahead of station startup, especially for mutations.
export function parse(args: readonly string[]) {
  const words: string[] = []
  const flags: Record<string, string> = Object.create(null)
  for (let i = 0; i < args.length; i++) {
    const word = args[i]!
    if (!word.startsWith('--')) {
      words.push(word)
      continue
    }
    const key = word.slice(2).split('=')[0]!
    if (key in flags) throw Error('Duplicate option --' + key)
    const inline = word.includes('=')
    if (binary.has(key)) {
      if (inline) throw Error('Unexpected value for --' + key)
      flags[key] = 'yes'
    } else {
      const value = inline ? word.slice(key.length + 3) : args[++i]
      if (!value || value.startsWith('--')) throw Error('Missing value for --' + key)
      flags[key] = value
    }
  }
  const profile = profileName(flags.profile ?? 'home')
  const [first = '', second = ''] = words
  const nested = [
    'sources',
    'inputs',
    'record',
    'flights',
    'hunt',
    'ais',
    'sensors',
    'signal',
    'spectrum',
    'station',
    'audio',
    'config',
    'jobs',
    'log',
    'memory'
  ].includes(first)
  const verb = nested ? first + ' ' + second : first
  const params = words.slice(nested ? 2 : 1)
  const expect = (count: number, options: string[] = []): void => {
    if (params.length !== count) throw Error('Expected ' + count + ' argument(s) after ' + verb)
    for (const key of Object.keys(flags))
      if (!['profile', 'json', ...options].includes(key))
        throw Error('Unexpected option --' + key + ' for ' + verb)
  }
  return { verb, params, flags, profile, expect }
}
type Input = ReturnType<typeof parse>
const sections = {
  'flights list': 'flights',
  'ais list': 'vessels',
  'sensors list': 'sensors',
  'signal list': 'bursts',
  'hunt list': 'bursts',
  'memory list': 'bank',
  'log list': 'journal'
} as const
const tuning = ['plan', 'source', 'gain', 'squelch', 'direct', 'tuner', 'step', 'bw']
const receiverOptions = ({ flags: f }: Input) => {
  if (f.direct && f.tuner) throw Error('Choose either --direct or --tuner')
  return {
    ...(f.source && { source: f.source }),
    ...(f.gain && { gain: f.gain === 'auto' ? null : numeric(f.gain) }),
    ...(f.step && { step: numeric(f.step) }),
    ...(f.bw && { bw: numeric(f.bw) }),
    ...(f.squelch && { squelch: numeric(f.squelch) }),
    ...(f.direct || f.tuner ? { direct: !!f.direct } : {})
  }
}
type Result = { value: unknown; conflict?: boolean }

// The station owns planning. A mutation is allowed automatically only on
// receipt of a plan with an explicit, empty list of impacts.
export async function execute(input: Input, send: Send): Promise<Result> {
  const {
    verb,
    flags: f,
    params: [a = '', b = ''],
    expect
  } = input
  const call = (request: unknown) => send(parseCommand(request))
  const state = async () => (await call({ op: 'status' })) as Snapshot
  const result = async (cmd: unknown) => ({ value: await call(cmd) })
  const tune = async (patch: object): Promise<Result> => {
    const plan = (await call({ op: 'plan', config: { ...patch, ...receiverOptions(input) } })) as Plan
    if (!Array.isArray(plan.impacts)) throw Error('Malformed station plan')
    if (f.plan || plan.impacts.length) return { value: plan, conflict: !f.plan }
    return result({ op: 'apply', id: plan.id, revision: plan.revision })
  }
  if (Object.hasOwn(sections, verb)) {
    expect(0)
    return { value: (await state())[sections[verb as keyof typeof sections]] }
  }
  switch (verb) {
    case 'status':
    case 'station status':
    case 'stop':
    case 'station shutdown':
    case 'shutdown':
    case 'clip':
      expect(0)
      return result({ op: verb.replace('station ', '') })
    case 'sources list':
      expect(0)
      return { value: ((await call({ op: 'sources' })) as Snapshot).sources }
    case 'jobs list': {
      expect(0)
      const { running, config, recording, device } = await state()
      return { value: { running, config, recording, device } }
    }
    case 'config show': {
      expect(0)
      const { config, inputs, center } = await state()
      return { value: { config, inputs, center } }
    }
    case 'events':
      expect(0, ['after'])
      return result({ op: 'events', after: numeric(f.after ?? '0') })
    case 'start':
      expect(0, tuning)
      return tune({})
    case 'tune':
      expect(1, [...tuning, 'mode'])
      return tune({ job: 'listen', hz: numeric(a), ...(f.mode && { mode: f.mode.toUpperCase() }) })
    case 'replay': {
      expect(a ? 1 : 0, [...tuning.filter((x) => x !== 'source'), 'mode'])
      const { inputs } = await state()
      if (!inputs.file) throw Error('Set an input first with inputs set --file PATH [--center HZ]')
      return tune({
        source: 'file',
        hz: a ? numeric(a) : inputs.fileHz,
        mode: (f.mode ?? 'wfm').toUpperCase()
      })
    }
    case 'return': {
      expect(0, ['plan'])
      const { previous } = await state()
      if (!previous) throw Error('No previous listening configuration')
      return tune(previous)
    }
    case 'flights start':
      expect(0, ['source', 'gain', 'plan'])
      return tune({ job: 'adsb' })
    case 'ais start':
      expect(0, ['source', 'gain', 'plan'])
      return tune({ job: 'listen', mode: 'NFM', hz: 162000000 })
    case 'hunt start':
      expect(0, ['source', 'gain', 'center', 'span', 'plan'])
      return tune({
        job: 'hunt',
        ...(f.center && { hz: numeric(f.center) }),
        ...(f.span && { bw: numeric(f.span) })
      })
    case 'apply':
      expect(1, ['revision'])
      if (!f.revision) throw Error('Pass --revision from the reviewed plan')
      return result({ op: 'apply', id: a, revision: numeric(f.revision) })
    case 'center':
      expect(2)
      return result({ op: 'center', lat: numeric(a), lon: numeric(b) })
    case 'inputs set':
      expect(0, ['tcp', 'soapy', 'file', 'center', 'sbs'])
      if (!(f.tcp || f.soapy || f.file || f.sbs)) throw Error('Choose --tcp, --soapy, --file or --sbs')
      if (f.center && !f.file) throw Error('--center needs --file')
      if (f.file && !f.center && !/\.sigmf-data$/i.test(f.file))
        throw Error('Raw I/Q needs --center HZ')
      return result({
        op: 'inputs',
        ...(f.tcp && { tcp: f.tcp }),
        ...(f.sbs && { sbs: f.sbs === 'off' ? '' : f.sbs }),
        ...(f.soapy && { soapy: f.soapy }),
        ...(f.file && { file: resolve(f.file) }),
        ...(f.center && { fileHz: numeric(f.center) })
      })
    case 'record audio':
    case 'record iq':
    case 'record stop':
      expect(0)
      return result({ op: 'record', kind: verb.slice(7) })
    case 'record list':
      expect(0)
      return { value: (await state()).journal.filter((x) => !!x.file) }
    case 'memory import': {
      expect(1, ['merge'])
      const file = await stat(a)
      if (!file.isFile() || file.size > 4 * 1024 * 1024)
        throw Error('Expected a bookmark JSON file no larger than 4 MiB')
      const data: unknown = JSON.parse((await readFile(a, 'utf8')).replace(/^\uFEFF/, ''))
      const { bank, revision } = await state()
      const preview = previewBookmarks(data, bank)
      const merged = f.merge ? preview.add.length : 0
      if (merged) await call({ op: 'bank', revision, bank: [...bank, ...preview.add] })
      return { value: { ...preview, merged } }
    }
    case 'memory add': {
      expect(b ? 2 : 1, ['mode'])
      const { bank, config, revision } = await state()
      const hz = b ? numeric(b) : config.hz
      const mode = f.mode?.toUpperCase() ?? config.mode
      if (
        !a.trim() ||
        bank.some(
          (x) => x.name.toLowerCase() === a.trim().toLowerCase() || (x.hz === hz && x.mode === mode)
        )
      )
        throw Error('Empty name or duplicate memory')
      return result({ op: 'bank', revision, bank: [...bank, { name: a.trim(), hz, mode }] })
    }
    case 'memory tune':
    case 'memory remove': {
      expect(1, verb === 'memory tune' ? tuning : [])
      const { bank, revision } = await state()
      const matches = bank.filter((x) => x.name === a)
      if (matches.length !== 1) throw Error('Use a unique name from memory list')
      const entry = matches[0]!
      return verb === 'memory tune'
        ? tune({ hz: entry.hz, mode: entry.mode })
        : result({ op: 'bank', revision, bank: bank.filter((x) => x !== entry) })
    }
    case 'log recall': {
      expect(1, tuning)
      const entry = (await state()).journal.find((x) => x.id === a)
      if (!entry) throw Error('Use an id from log list')
      return tune({ hz: entry.hz, mode: entry.mode })
    }
    case 'log pin': {
      expect(1, ['detail'])
      const { hz, mode } = (await state()).config
      return result({ op: 'pin', name: a, hz, mode, detail: f.detail ?? '' })
    }
    default:
      throw Error('Unknown command. Run bandshift --help')
  }
}

export function formatStream(verb: string, event: StationEvent) {
  if (event.type === 'error') throw Error(event.message)
  if (event.type === 'audio') return verb === 'audio pipe' ? event.pcm : undefined
  if (event.type === 'spectrum')
    return verb === 'spectrum watch' ? { peak: event.peak, bins: Array.from(event.bins) } : undefined
  if (verb === 'station watch') return event.state
  const section = verb.replace(' watch', ' list')
  return Object.hasOwn(sections, section)
    ? event.state[sections[section as keyof typeof sections]]
    : undefined
}

async function watch({ verb, expect, flags, profile }: Input) {
  expect(0, verb === 'audio pipe' ? ['limit'] : ['ndjson', 'limit'])
  if (verb === 'audio pipe' && (process.stdout.isTTY || flags.json))
    throw Error('Pipe raw PCM to a file or player')
  const limit = flags.limit ? numeric(flags.limit) : Number.MAX_SAFE_INTEGER
  if (!Number.isSafeInteger(limit) || limit < 1) throw Error('Use a positive integer limit')
  const done = Promise.withResolvers<void>()
  let count = 0
  const detach = await subscribe(profile, (event) => {
    if (count >= limit) return
    try {
      const output = formatStream(verb, event)
      if (output === undefined) return
      if (process.stdout.writableLength > 4194304) throw Error('Output stalled')
      process.stdout.write(Buffer.isBuffer(output) ? output : JSON.stringify(output) + '\n')
      if (++count === limit) done.resolve()
    } catch (e) {
      done.reject(e)
    }
  })
  const stop = () => done.resolve()
  process.once('SIGINT', stop)
  try {
    await done.promise
  } finally {
    process.off('SIGINT', stop)
    detach()
  }
}

export async function run(args: string[]) {
  if (!args.length || args.includes('--help') || args[0] === 'help' || args[0] === '-h') {
    console.log(help)
    return
  }
  const input = parse(args)
  const { profile, verb, expect, flags } = input
  if (verb === 'serve') {
    expect(0)
    const { serve } = await import('./server.ts')
    await serve(profile)
    return
  }
  if (
    [
      'station watch',
      'flights watch',
      'ais watch',
      'sensors watch',
      'hunt watch',
      'signal watch',
      'spectrum watch',
      'audio pipe'
    ].includes(verb)
  )
    return watch(input)
  const { value, conflict } = await execute(input, (cmd) => request(profile, cmd))
  console.log(JSON.stringify(value, null, flags.json ? 0 : 2))
  if (conflict) {
    const { id, revision } = value as Plan
    console.error(
      'Review impacts, then run bandshift apply ' +
        id +
        ' --revision ' +
        revision +
        ' --profile ' +
        profile
    )
    process.exitCode = 2
  }
}
