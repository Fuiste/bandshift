# bandshift

a receive-only radio workstation for windows x64. tune a broadcast, rewind the last minute, look for repeating bursts or switch the receiver to 1090 mhz and follow aircraft. the electron desktop and command line control the same local station.

**[windows installer](https://github.com/Fuiste/bandshift/releases/download/v0.2.2/bandshift-0.2.2-windows-x64-setup.exe)** · [portable zip](https://github.com/Fuiste/bandshift/releases/download/v0.2.2/bandshift-0.2.2-windows-x64.zip) · [sha-256 checksums](https://github.com/Fuiste/bandshift/releases/download/v0.2.2/SHA256SUMS.txt) · [all releases](https://github.com/Fuiste/bandshift/releases)

![bandshift receiving live wideband fm on a nooelec at 94.9 mhz, with the spectrum, waterfall, gain and audio history visible](docs/screenshots/receiver.png)

*live reception on a nooelec nesdr smart v5. the station name comes from a saved memory. the flight and hunt examples below use the built-in simulator.*

## install and listen

**upgrading from 0.1.x** — the wire protocol and profile format are compatible. finish recordings, close the old window and run `bin\bandshift.cmd station shutdown` from the old app folder before upgrading. otherwise the new desktop can reconnect to the previous background station.

1. download the installer and run it for your windows account, or extract the **entire** portable zip and open `Bandshift.exe`. both include the station, cli, native dsp worker and desktop. no node installation is needed. the binaries are unsigned. compare `Get-FileHash .\bandshift-0.2.2-windows-x64-setup.exe -Algorithm SHA256` with the published sums.
2. close other apps using the same tuner. if your rtl-sdr already works in sdr++ or adsb1090, bandshift checks their usual windows locations for `rtlsdr.dll`. usb drivers and vendor libraries are separate. see [receiver setup](docs/radio.md#select-an-input) for search paths and overrides.
3. on first launch a lone rtl receiver is selected and idle. click **start** or press **space**. to try it without hardware, open the source selector at upper right and choose **demo**. selecting an input starts it.
4. press **f** to enter a frequency in mhz. try a local fm station in **wfm**. the included memories are seattle examples. use **memories → import** to preview and merge an sdr++ bookmark file.
5. press **stop** in the bottom bar to give the tuner back to other apps. **closing the window leaves the station and any recording running.** to exit the background station too, run `bin\bandshift.cmd station shutdown` from the app folder.

### choose an input

| source | what you need |
| --- | --- |
| rtl-sdr | a compatible usb setup and x64 `rtlsdr.dll` plus its dependencies. set `BANDSHIFT_RTL_DLL` to the full dll path to override detection. the [nesdr v5](https://support.nooelec.com/hc/en-us/articles/10470422657047-NESDR-SMArt-v5-FAQ) supports direct q sampling for hf. check your model and antenna. |
| soapysdr | a 0.8 runtime, a device module and a receiver supporting 2.4 ms/s cf32 on rx channel zero. set `BANDSHIFT_SOAPY_DLL` if needed. |
| rtl_tcp | a trusted `host:port`. the stream has no tune readback. the requested frequency is marked unverified. |
| i/q file | interleaved unsigned 8-bit i/q at 2.4 ms/s. choose a sigmf data file with its metadata alongside, or enter the original center for raw uc8. replay runs once at real speed. |
| demo | generated spectrum, test tone, flight tracks and bursts. no hardware required. |

configure files, device filters and network feeds from the source menu. restart the **station** after changing driver environment variables. the [radio guide](docs/radio.md) includes filter widths, gain, driver details and sample formats.

## at the console

![bandshift’s native windows header with the five workspaces and integrated minimize, maximize and close buttons](docs/screenshots/header.png)

drag the logo or empty header space to move the window. double-click there to maximize or restore. the windows controls sit beside station settings. closing the desktop leaves the station running.

**1 · receiver** — am, wide and narrow fm, usb, lsb and cw. click the spectrum to tune, change the filter and squelch, hold peaks or freeze the display while reception continues. scrub up to 60 seconds of local audio history. **30s** saves up to the last 30 seconds of live audio. **rec** writes a 48 khz mono wav. use **ctrl+k** for raw i/q recording.

**2 · flights** — decode 1090 mhz ads-b df17 reports locally. select an aircraft for altitude history, speed, course and climb rate. reports without a position can still appear in the list. the offline world chart opens at local zoom and keeps the illustrated puget sound close-up. click the coordinates to save a map center between 85° south and 85° north. use negative values for south and west.

![simulated aircraft and a selected track over the offline puget sound map](docs/screenshots/flights.png)

click **200 nm** to fit a 200 nautical mile radius around the saved center with 5% clearance. click again to return to your previous zoom. actual reception range depends on your antenna, terrain and the aircraft’s altitude.

![regional flight chart showing the 200 nautical mile radius around the saved map center](docs/screenshots/region.png)

use the wheel, trackpad or +/− buttons to zoom. the range rings have their own toggle. zoom follows the system’s reduced-motion setting.

the station runs one active receive chain per profile. opening a tab leaves the radio alone. starting local ads-b during fm playback offers a handoff, including the effect on recordings. **restore** recalls your listening settings. for flights alongside audio, set an independent sbs / basestation feed from a separate decoder. use trusted endpoints for both network inputs.

**3 · signal hunt** — scan a window up to 2.4 mhz wide. inspect 90 seconds of activity, narrow the list by signal-to-noise ratio and pin a burst to the logbook. the detector estimates frequency, duration and recurrence. nearby peaks can merge.

![signal hunt showing recurring synthetic pulses, their intervals and measured strength](docs/screenshots/hunt.png)

**4 · lab** — listen on both ais channels, align a 120-line-per-minute weather fax and save a png, plot carrier drift during a satellite pass, decode acurite 00592txr sensors, compare averaged 21 cm spectra or keep a shortwave listening log. the drift and hydrogen instruments export csv. pass prediction and calibrated radio astronomy are outside this release.

![the six radio projects in the lab, with ship traffic selected](docs/screenshots/lab.png)

**5 · logbook** — revisit a marker, inspect a pinned observation, preview the first minute of a wav, or replay a saved sigmf capture. save observations and export instrument plots before replay ends or you change inputs.

| keys | action |
| --- | --- |
| `1`–`5` · `ctrl+k` · `?` | switch workspace · commands · shortcuts |
| `f` · arrow keys | enter mhz · step the receiver |
| `space` · `m` · `p` | start or pause/resume audio · mute · freeze the plot |
| `r` · `l` · `esc` | record or finish · listening note · leave expanded view |

## command line

open powershell in the folder containing `Bandshift.exe`. the cli uses the bundled runtime and connects to the same **home** profile as the desktop. either client starts the station on demand. frequency and bandwidth arguments are **integer hz**.

~~~powershell
$bs = (Resolve-Path .\bin\bandshift.cmd).Path
& $bs --help
& $bs sources list
& $bs status --json
& $bs tune 94900000 --mode wfm --source rtl:0
& $bs spectrum watch --ndjson --limit 3
~~~

use an id from `sources list` or replace `rtl:0` with `demo`. the cli tunes the station. open the desktop to hear it, or pipe `audio pipe` to a player that accepts signed 16-bit little-endian mono pcm at 48 khz.

### review a handoff

a command that would interrupt a job, change sources, switch signal paths or end a recording returns a plan and exits with code 2. request a plan explicitly to inspect it before committing. check the impacts first.

~~~powershell
$plan = & $bs flights start --plan --json | ConvertFrom-Json
$plan.impacts
$plan.config
~~~

to accept that exact plan, run the following in the same shell. if another client has changed the station, request a fresh plan.

~~~powershell
& $bs apply $plan.id --revision $plan.revision
& $bs flights list --json
& $bs stop
& $bs station shutdown
~~~

### useful commands

| after `& $bs` | result |
| --- | --- |
| `tune 14230000 --mode usb --direct` | try 20 m on a compatible direct-q receiver |
| `hunt start --center 433920000 --span 800000` | look for bursts in an 800 khz window |
| `inputs set --sbs 127.0.0.1:30003` | follow an independent feed until disabled with `inputs set --sbs off` |
| `return --plan` | preview restoring the previous listening setup |
| `clip` · `record audio` · `record iq` · `record stop` | save recent audio or control recording |
| `inputs set --file .\sample.sigmf-data` then `replay --mode am` | configure a capture and replay it in am |
| `memory import .\bookmarks.json` | preview changes, add `--merge` to save new memories |
| `events --after 0` · `station watch --ndjson` | read the journal of station changes or follow current state |
| `serve --profile bench` | run a separate foreground station. pass `--profile bench` to either client to join it |

### files and troubleshooting

- the default profile lives at `%LOCALAPPDATA%\Bandshift\stations\home`. keep its `station.key` private. `session.sqlite` holds settings, receipts and history. set `BANDSHIFT_HOME` on both clients before starting a station to relocate the profile root.
- recordings go in the profile’s `captures` folder. raw i/q uses **288 mb per minute**. each recording is capped at 8 gib for i/q or 2 gib for wav, subject to available space. keep each sigmf metadata file with its data. starting or ending raw capture reopens the receiver.
- **device missing or busy** — check the x64 dll and usb setup, stop the other receiver app and rescan. after changing driver paths, shut down the station and relaunch from the updated environment.
- **silent audio** — choose a listening mode, press play, check mute and move the squelch threshold lower. for hf check direct sampling support and the antenna. try demo to isolate the playback path.
- **empty map** — check the saved center and try **200 nm** to find aircraft outside the local view. verify the selected input and antenna. an address alone cannot locate an aircraft. local fixes need compatible airborne position messages. use the simulation to explore the map without reception.

## build from source

use windows x64, node.js 24.16 or later, pnpm 12.17.0 and [zig 0.13.0](https://ziglang.org/download/0.13.0/release-notes.html). put zig on the path or set `ZIG` to its absolute executable path. the initial build downloads the electron distribution.

~~~powershell
git clone https://github.com/Fuiste/bandshift.git
cd bandshift
pnpm install --frozen-lockfile
pnpm run build
node scripts/native.mjs --test
pnpm test
pnpm start
~~~

use `node dist/cli.cjs --help` for the development cli. `pnpm run package` builds the installer and portable zip under `release\`. stop any development station before testing an installed build on the same profile.

### how it works

- [domain](src/domain.ts) defines the command schema, pure tuning decisions and state transitions. [signal](src/signal.ts) folds peaks into bursts and reconciles aircraft reports. the [renderer](src/ui/program.ts) maps typed messages to a new model and commands. [its effect runtime](src/ui/runtime.ts) manages requests, timers and subscriptions.
- [the station](src/station.ts) processes commands and receiver notices on one scoped fiber. the [desktop](src/main.ts) and [cli](src/cli.ts) share an effect v4 [http client](src/client.ts) and [server](src/server.ts) over an authenticated local named pipe. the [store](src/store.ts) commits event patches, receipts and snapshots in sqlite.
- the [native worker](native/main.cpp) keeps sample processing out of the js event loop. it performs filtering, demodulation, fft and protocol decoding. clients receive spectrum and audio frames. raw samples cross the worker boundary for recording on request.
- the [original design](design/station.md) also discusses future multi-channel planning. this release handles one active tuner per profile and an optional sbs feed.

[follow a tune through the architecture](docs/architecture.md) for the service layers, error handling, resource lifetimes and test seams.

### flight map performance

the [chart worker](src/ui/atlas-worker.ts) draws the region around your center from bundled geography. the renderer reuses that image during zoom and draws city labels, range rings, aircraft and trails separately. normal builds include the chart data. `node scripts/map.cjs` regenerates the puget sound close-up from [the map artwork](design/sound.js). see [offline chart data](docs/architecture.md#offline-chart-data) to rebuild the world chart, place labels or shaded relief.

`pnpm run bench:flights` runs an isolated 60 hz electron window with a synthetic feed. it measures animation-frame intervals during repeated local and regional zooms, window resizing and updates to 100 aircraft. it checks marker alignment at 200 nm, return to the previous zoom, focus, selection, wheel zoom and track expiry. the benchmark uses no radio or live station. offscreen timings measure renderer cadence and can differ from the frames presented on your display.

### verification

the 0.2.0 packaged renderer at 1440 × 900 averaged **60.0 fps** on repeated zooms, **56.4 fps** while resizing and **58.2 fps** on zooms with 100 simulated aircraft. no stale frames across 45 sizes. two resize frames and two dense-traffic frames exceeded 25 ms. these are single-machine measurements.

in a separate 0.2.0 replay at 2.4 million samples/s, all 288,000 pcm samples and 120 spectra matched the direct worker output. an rtl_tcp loopback preserved all 25,165,824 bytes in a sigmf recording. both used synthetic data. the physical radio results below are from the original release.

| path | exercised for 0.1.0 |
| --- | --- |
| windows x64 + physical nesdr smart v5 | fm spectrum and wav recording, am and hf direct-q reception path, nfm, retuning, i/q capture, 433.92 mhz burst detection and 1090 mhz reception |
| flight decoding | live aircraft reports and replay of a local 75-second capture with 28 crc-valid df17 frames and eight position fixes |
| desktop and cli | packaged app, cross-client retuning, handoff, recording, closing the desktop with the station active, shutdown and extracted portable cli |
| driver fixtures and loopback | soapysdr, rtl_tcp and sbs. physical qualification was limited to the nooelec |
| generated signals and fixtures | six demodulators, squelch, decoder checks, ais, weather sensor frames and lab instruments. live lab reception remains antenna and signal dependent |

## credits

original console artwork, icons and project plates. [map credits](design/sound.js) cover generalized usgs data in the puget sound illustration. the world chart uses [natural earth](https://www.naturalearthdata.com/about/terms-of-use/) vectors and place names. pacific northwest shading comes from [noaa etopo 2022](https://doi.org/10.25921/fd45-gt74). use the chart for radio monitoring only. it is unsuitable for navigation.

bundled font licenses cover [anton](design/fonts/anton-OFL.txt), [barlow](design/fonts/barlow-OFL.txt) and [source code pro](design/fonts/sourcecodepro-OFL.txt). the package includes electron and effect notices.

field references include the [coast guard channel table](https://navcen.uscg.gov/us-vhf-channel-information) and [pacific weather fax schedule](https://ocean.weather.gov/shtml/pacsch.php/1000). the example frequencies do not imply an active transmission.
