# bandshift / proposed station

**design 01 · architecture proposal**  
this is the original proposal. see the [release overview](../README.md) and [receive chains](../docs/radio.md) for shipped behavior. the initial release owns a single active receive chain per profile with an optional separate sbs feed. multi-channel scheduling, cross-platform packaging and benchmark targets below remain design work.

one headless station per profile. the desktop and cli are peers. a recording, sweep or decoder belongs to the station and can outlive both clients. only the station owns a physical receiver. the initial scope is receive-only.

## the contract

```text
 electron renderer → isolated preload → main ─┐
                                              ├→ local station → validated commands
 cli / json / ndjson ─────────────────────────┘                      │
                                                pure decisions + state folds
                                                                    │
                                           effect v4 resource interpreters
                                          ╱             │                 ╲
                               adapter workers     journal / files      event cursors
                                      │
                            bounded sample blocks → channelizer → audio / fft / decoders
```

use the meshcord pattern of an authenticated, user-local pipe or unix socket, one schema for both clients and a replayable event cursor. the renderer sees a typed bridge with no filesystem, device or driver handles. closing the last client releases its subscriptions. station shutdown is an explicit command. importing samples, running a remote input and exposing the station over a network are three different permissions. no station listener on the lan by default.

## functional core

write the domain in strict typescript with effect v4. make illegal states unrepresentable with opaque units, discriminated unions, smart constructors, nonempty collections and exhaustive elimination. keep time, random ids, observed capabilities and device replies explicit. these signatures describe the design, independent of library syntax.

```text
plan       ∷ capabilities × station × intent → rejected | ready plan | consent impact plan
decide     ∷ station × command              → either fault (nonempty event × list instruction)
evolve     ∷ station × event                → station
replay     ∷ station × list event           → station
update     ∷ view × input                  → view × list client_request
present    ∷ projection × view              → scene
interpret  ∷ instruction                   → effect observation driver_fault services
```

- `replay = foldl evolve`. observations become typed input to the next decision. a requested frequency and a verified tuned frequency are different facts. views derive from the committed projection and local interaction state. no component owns a second copy of receiver truth.
- commands, events and adapter instructions are data. the same interpreter interface admits real devices, recorded traces, simulated clocks and deterministic faults. build long-lived services with layers, scoped acquisition, interruption and finalizers. keep the effect runtime at the edge of the pure algebra.
- model desktop interaction as a fold over input messages. a small interpreter patches the scene and schedules drawing. any framework is confined to this boundary. view lifecycle callbacks cannot start a scan, reserve a tuner or reopen a device.
- serialize commands per independently tunable resource. plan against a revision, including capabilities and active consumers. commit the intent and idempotency key, execute the scoped operation and record the observed result. publish only committed events. after a crash reconcile unfinished work against actual device state before retrying. never promise exactly-once hardware effects.

### example · one tuner, two jobs

the receiver is playing 94.900 mhz. flights opens on a sample, previous session or existing feed. until the user starts local decoding, no tuning command exists.

a physical source describes a set of shared tuning groups, allowed center frequencies, sample rates, usable bandwidth, modes, gain stages, direct sampling paths and clock characteristics. for a group with usable half-width `u` after filter margins and each requested interval `[loᵢ, hiᵢ]`, the admissible centers are

```text
allowed_centers ∩ ⋂ᵢ [hiᵢ − u, loᵢ + u]
```

reject empty intervals and incompatible paths, rates or clocks. prefer the existing center and keep protected work running. nearby virtual channels can share samples. 94.9 and 1090 mhz cannot share the example 2.4 ms/s window. first offer an independent flight feed or another qualified tuner. otherwise return the exact interruption, pending recordings and restoration plan. allow cancel without side effects.

acceptance names the exact plan and revision. stale acceptance triggers replanning. finish any affected recording before changing the device. verify the applied profile, mark the gap, then start the decoder. on failure or stop, restore and read back the prior configuration. failed verification leaves an explicit degraded state. a missing source stays missing. do not fall through to a different radio.

## input algebra and dsp

| input | supplies | boundary |
|---|---|---|
| native rtl-sdr | i/q, capabilities, settings and readback | first physical qualification on a nesdr smart v5. [hf uses the q branch](https://support.nooelec.com/hc/en-us/articles/10470422657047-NESDR-SMArt-v5-FAQ) with a suitable antenna. |
| soapysdr | i/q plus [per-channel capability queries](https://github.com/pothosware/SoapySDR/blob/master/include/SoapySDR/Device.hpp) | second hardware family. probe ranges and shared oscillator constraints. unsupported settings carry a reason. |
| rtl_tcp or a remote sample service | network i/q | explicit endpoint and bounded jitter buffer. expose only controls the protocol can verify. |
| sigmf or raw i/q | immutable samples and timebase | seek, loop and reproduce tests. raw input needs format, rate and center. no hardware writes. |
| independent ads-b feed | messages or tracks | no local tuning rights. retain source, age and gaps. distinguish stale, decoded and displayed aircraft. |

deduplicate handles for the same physical device across drivers. if another application owns the device, leave it alone. support read-only bookmark import with a preview and explicit duplicate handling. keep gain, sample rate and antenna settings per source and purpose. never turn bias power on from a preset.

model stateful transforms as causal functions `(state, block) → (state′, output)`. compose mixers, filters, decimators, demodulators and decoders at block boundaries. preserve an immutable reference implementation as the oracle. represent missing samples as gaps and reset dependent filter state explicitly.

a worker owns a bounded pool of buffers. transfer each block under a single-writer lease. recycle only after the last consumer releases it. prefer a pure block implementation until a benchmark justifies a fused loop, local mutation, wasm or native simd behind the same interface. keep drivers and compute off the electron ui thread. avoid a fiber, object or json event per sample.

### proposed performance checks

these are targets for qualification, with no measured results yet.

| workload | proposed test and acceptance |
|---|---|
| ingest | 2.4 million complex samples/s × 2 bytes for unsigned 8-bit i/q gives 4.8 million bytes/s or 17.28 gigabytes/hour. a 4096-sample block arrives every 1.707 ms. target steady throughput above input rate with 25% headroom. measure queue depth and p99 processing time. |
| listen + spectrum | replay ten minutes at real time. target uninterrupted audio, zero unreported gaps and p95 tune-to-audio below 150 ms. test the live device separately. |
| display | aim for 20 spectrum frames/s and p95 command feedback under 50 ms. downsample to viewport width. a lagging renderer may drop old frames and report how many. |
| capture | reserve a byte quota before starting. stall the writer and fill the disk in tests. surface discontinuities or terminate cleanly, preserving the valid prefix. a 30 s raw pre-roll costs 144 million bytes at the example rate. audio rewind is cheaper. |
| decoder | use recorded aircraft frames with known message times, duplicates, integrity failures and dropouts. verify decoded identities, positions, source, expiry and counts against the fixture. |

sqlite holds sessions, settings, receipts, metadata and an ordered journal. bulk captures live in files with format, time, center, source and gap metadata. separate bounded binary streams carry displays and audio. disconnecting a slow observer cannot stall recording. a renderer pause affects only drawing. client audio pause affects only playback.

## proposed cli

```sh
bandshift serve --profile home
bandshift sources list --json
bandshift tune 94900000 --mode wfm --source rx1 --plan
bandshift flights start --source rx1 --plan
bandshift apply "$plan_id" --revision "$revision"
bandshift flights watch --ndjson
bandshift hunt start --center 433920000 --span 800000 --source rx1 --plan
bandshift log list --json
```

both clients use the same command ids, revision checks, typed errors and event cursors. examples assume the default client profile is home. integer frequency arguments use hz. the cli returns a structured conflict during noninteractive use and never silently steals a tuner.

## laws to test before connecting hardware

1. replaying a concatenation equals replaying its two parts in order. snapshots plus suffixes reconstruct the same state as full replay.
2. navigating, selecting a contact, freezing a plot or cancelling a plan yields no tuner instruction. clipping history cannot end an active recording.
3. every accepted plan fits all undisplaced channels. a stale plan or a repeated idempotency key cannot produce a second retune.
4. splitting a gapless block at any sample boundary preserves output and final filter state within a declared numerical tolerance. compare optimized kernels against the reference on generated data and recorded fixtures.
5. cli and desktop commands with the same input trace produce identical receipts and projections. every acquisition releases exactly once under cancellation, hot unplug and failure.

## after approval

create the public repository under the approved name. keep each change small, tested and independently reviewable. suggested first commits follow.

```text
docs(design): record the approved console and station decisions
chore(repo): pin the effect v4 toolchain and checks
feat(domain): define normalized receiver capabilities
feat(planner): compute compatible tuning windows and conflicts
feat(station): interpret receiver plans against replay fixtures
feat(cli): expose station status and plan inspection
feat(desktop): render the same station projection in electron
```

then qualify the nooelec, listening and recording, flight decoding, signal hunting, a second hardware adapter and each lab decoder in separate slices. keep a support matrix split by fixture, physical device and operating system. package the station, cli and desktop together.
