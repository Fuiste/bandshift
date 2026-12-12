# how bandshift runs

one station owns the tuner for a profile. electron and the cli can both leave without tearing down a recording. a different profile gets a different pipe, database and capture directory. it still needs its own hardware to receive simultaneously.

## follow a tune

1. [the cli](../src/cli.ts) parses arguments through `effect/cli`. [the renderer](../src/ui/program.ts) reduces a message and a model into the next model and a sequence of commands. local display changes end there. a tune produces a plan request.
2. [the desktop](../src/main.ts) checks the invoking window and frame. [the command handler](../src/desktop.ts) validates the payload before using the station client. the sandboxed page has no filesystem or node access. only the cli can request a station shutdown.
3. [the client layer](../src/client.ts) provides `StationClient` over effect’s `HttpClient` with a scoped node agent. the [profile](../src/protocol.ts) supplies a windows named pipe and a private bearer key. the url uses localhost for http framing. the transport opens no tcp listener. concurrent requests share a startup gate. missing stations launch on demand, except for shutdown. the [background entry point](../src/daemon.ts) starts the same server as `serve` without parsing the cli twice.
4. [the server](../src/server.ts) acquires the pipe before building the station layer. `NodeHttpServer` owns the listener. `HttpRouter` dispatches authenticated readiness, command and stream requests. only the node adapter configures the native server and socket timeouts. the [domain schemas](../src/domain.ts) validate commands and [the response schemas](../src/contract.ts) distinguish a plan, a page of events and a snapshot.
5. [the mailbox](../src/mailbox.ts) serializes requests, driver reports and hardware loss. the calling fiber waits on a `Deferred`. once accepted, the command belongs to the station fiber, so closing a window midway through a retune cannot cancel the hardware transition.
6. [the pure planner](../src/domain.ts) checks the source, usable passband and current work. it returns a rejection, a ready plan or one requiring consent. the cli prints an unaccepted conflict and exits with code 2. the desktop presents the same impacts in its handoff dialog.
7. [the station](../src/station.ts) checks the plan id and revision before applying. a stale plan needs a fresh review. a failed acquisition releases its scope before attempting restoration. the [store](../src/store.ts) records event patches, materialized state and write receipts in sqlite transactions. reusing an apply id with the same payload can return the previous receipt without tuning twice.

## lifetimes and failure

| owner | resources | end of scope |
| --- | --- | --- |
| station process | http server, station layer, store, mailbox and publication fibers | shutdown drains the http reply and releases the pipe |
| receiver | native worker, input stream, timeouts and optional capture writer | retune, stop or device loss closes the old session and finalizes recording |
| independent sbs feed | scoped connection and reconnect loop | changing the endpoint discards old reports without retuning the receiver |
| electron window | ipc handlers, in-flight requests, one event subscription | closing releases the client while the station keeps running |
| renderer | model, dispatch queue, timers, audio and canvas resources | page teardown interrupts outstanding commands and disposes the surface |
| chart request | one web worker and offscreen canvases | a new request cancels the old one. the worker exits after transferring its bitmaps or on interruption |
| cli invocation | client layer, request or streaming sink | completion, limits or interruption release the connection |

expected failures travel through the effect error channel. the station distinguishes command, driver, storage, capture and feed faults. client and desktop errors are translated at their respective boundaries. an ordinary receiver warning leaves controls available. a terminal subscription failure offers reconnect.

## where performance matters

- the windows launcher reuses node’s bytecode cache across invocations. it respects an existing `NODE_COMPILE_CACHE` setting. otherwise it uses `%LOCALAPPDATA%\Bandshift\compile-cache` or `%BANDSHIFT_HOME%\.compile-cache` for a relocated station root. first launch still has to compile the application.
- a single station fiber owns session handles and mutable working state. pure functions handle tuning decisions, persistent transitions, [telemetry](../src/observations.ts) and [signal analysis](../src/signal.ts). the [driver adapter](../src/radio.ts) uses effect streams for paced input and keeps synchronous callbacks at the native duplex boundary. each session has an epoch so late data from a retired driver cannot reach the next recording.
- the mailbox reserves capacity for loss notifications. overload rejects new commands, counts discarded external reports and ends a receiver session if its sample backlog reaches the limit. raw capture must never silently skip a block.
- [the native worker](../native/main.cpp) processes 2.4 million complex samples per second. the station sends framed pcm and fft data separately from json control messages. each broadcast is encoded once. slow clients have bounded queues and can lose telemetry. a client that would miss control state is disconnected.
- [the renderer runtime](../src/ui/runtime.ts) uses a queue for control messages, scoped fibers for timers and a single active request. sequence numbers discard stale replies. pcm and fft blocks go directly to bounded buffers. [the map](../src/ui/airspace.ts) reuses terrain and contact geometry while the viewport changes.
- the model, message, update and command separation follows [foldkit](https://foldkit.dev/). the project’s [transition advice](https://foldkit.dev/blog/foldkit-joins-effect) discourages starting new applications on 0.x. the runtime uses effect v4 directly and retains the existing canvas and web audio implementation.

## offline chart data

the station saves the map center per profile. zoom and range rings belong to the desktop view. [the projection](../src/ui/projection.ts) uses great-circle distance and bearing from the saved center to place aircraft, trails and geography on the same grid. at **200 nm**, the shorter side spans 420 nautical miles. that leaves 10 nm beyond the circle on each side. the second click restores the previous zoom.

[the chart loader](../src/ui/chart.ts) starts a scoped [web worker](../src/ui/atlas-worker.ts) when it needs a new region. the worker reads nearby 5° cells from the bundled vector index and draws coastlines, lakes, rivers, urban areas, major roads and boundaries into an offscreen canvas. it draws a second, finer version for close zooms and transfers both bitmaps to the renderer.

[the background layer](../src/ui/background.ts) keeps one chart across workspace changes. [its coverage](../src/ui/cartography.ts) includes room for zooming and most resizes. a larger view keeps the current chart visible while a replacement loads. changing the center clears the old geography immediately. labels and aircraft stay separate from the bitmaps.

### rebuild the chart

the generated assets ship in `src/ui/`. normal builds and offline viewing need no map downloads. to refresh a layer, run its command from the repository root after installing the development dependencies.

| layer | source and output |
| --- | --- |
| world vectors | [natural earth 1:10 million geojson](https://github.com/nvkelso/natural-earth-vector/tree/master/geojson), [public domain](https://www.naturalearthdata.com/about/terms-of-use/). [atlas.mjs](../scripts/atlas.mjs) checks the eight source files by sha-256 and writes `world.atlas`. |
| place labels | [natural earth populated places, v5.1.2](https://github.com/nvkelso/natural-earth-vector/blob/v5.1.2/geojson/ne_10m_populated_places_simple.geojson). [places.mjs](../scripts/places.mjs) verifies the file and writes 7,342 labels in priority order to `places.mjs`. |
| pacific northwest relief | noaa national centers for environmental information (2022), [etopo 2022 15 arc-second global relief model](https://doi.org/10.25921/fd45-gt74). ice surface, 41–54° n, 133–111° w, accessed 2026-12-12 via [noaa oceanwatch erddap](https://oceanwatch.pifsc.noaa.gov/erddap/info/ETOPO_2022_v1_15s/index.html). [relief.mjs](../scripts/relief.mjs) checks the elevation grid and writes shaded terrain to `pnw.relief` as a deflate-compressed grid of grayscale bytes. |
| puget sound close-up | [map.cjs](../scripts/map.cjs) uses electron to render [the local illustration](../design/sound.js) to `puget.webp` and extract the labels into `cities.mjs`. |

for the two natural earth commands, put the original geojson files in one directory. use the `ne_10m_` prefix and `.geojson` extension with the names in [the atlas source list](../scripts/atlas.mjs). save the populated places file alongside them. preserve the original bytes so the checksums match.

~~~powershell
$geo = 'C:\maps\geojson'
node scripts/atlas.mjs $geo
node scripts/places.mjs (Join-Path $geo 'ne_10m_populated_places_simple.geojson')
node scripts/relief.mjs
node scripts/map.cjs
pnpm run build:app
~~~

the relief command downloads about 66 mb with `curl`. to use an existing cache instead, pass the directory containing the four `<row>.dods` strips as its argument. the chart is for radio monitoring only and is unsuitable for navigation.

## verify a change

run `pnpm run check`, `pnpm test` and `node scripts/native.mjs --test` from the repository root. the [build instructions](../README.md#build-from-source) cover the toolchain. run `pnpm run bench:flights` separately with the machine idle.

- [station tests](../tests/station.test.ts) substitute a radio layer to simulate startup samples, cancellation, retune failures and device loss. [mailbox tests](../tests/mailbox.test.ts) fill the queue and check that terminal notices still arrive.
- [transport tests](../tests/server.test.ts) exercise the real named pipe with temporary profiles and a fake radio. they cover body limits, protocol compatibility, shutdown during streaming and stalled peers.
- [cli tests](../tests/cli.test.ts) supply a station layer and test stdio. [desktop tests](../tests/desktop.test.ts) use temporary captures and fake file selectors. [renderer tests](../src/ui/tests/) drive the model and runtime independently of electron.

a useful extension starts with a schema and pure transition. add an interpreter only where the operation needs a device, store or operating-system service. exercise both clients against the same behavior. keep `runMain` and `runFork` at application entry points.
