# receive chains

Bandshift runs one receive-only worker per active station input. A tuning change applies to that input and all its consumers. Opening a second tab cannot tune another band on the same receiver. Close other applications that own the USB device before selecting it. The station never asks a driver to transmit or enable antenna power.

## build and verify

Use Windows x64, Node.js 24.16 or newer, the package manager pinned in [package.json](../package.json), and [Zig 0.13.0](https://ziglang.org/download/0.13.0/release-notes.html). For the worker alone, Node and Zig suffice. Set the environment variable only if Zig is outside your search path. Substitute the location of your own copy.

~~~powershell
$env:ZIG = 'C:\tools\zig-0.13.0\zig.exe'
node scripts/native.mjs --test
~~~

The script checks the compiler version, targets baseline x86-64 Windows, strips debug information and normalizes the unsigned PE timestamp. It writes the worker to `dist/bin/bandshift-dsp.exe`. Intermediate files and Zig caches stay under `native/.build/`. The equivalent package command is `pnpm run build:native --test`. Omit `--test` for a worker-only build.

Tests cover FFT frequency, amplitude and burst coverage, six audio modes, squelch, sideband rejection, ADS-B, AIS and weather frames, interleaved sample replay, binary round trips, controls and release on failure. The DLL built from [fixture.c](../native/fixture.c) simulates two families of driver calls without opening USB. These checks establish software behavior on specific inputs. A physical receiver still needs a compatible driver, antenna, usable signal and separate reception checks.

## select an input

### local RTL-SDR

The station checks these paths in order and uses the first existing absolute path. Use trusted x64 builds. Put required vendor dependencies such as `libusb-1.0.dll` beside the driver. A found DLL can still fail to load or have no available receiver.

1. `BANDSHIFT_RTL_DLL`, pointing directly to `rtlsdr.dll`
2. `%LOCALAPPDATA%\Programs\SDRPlusPlus\rtlsdr.dll`
3. `%LOCALAPPDATA%\Programs\ADSB1090\rtlsdr.dll`
4. `%ProgramFiles%\SDRPlusPlus\rtlsdr.dll`
5. `%LOCALAPPDATA%\Bandshift\drivers\rtlsdr.dll`

Start the station after setting overrides. The [RTL adapter](../native/rtl.hpp) uses the [librtlsdr C API](https://github.com/osmocom/rtl-sdr/blob/master/include/rtl-sdr.h). It checks the selected USB index and any supplied serial number, requests 2.4 MS/s, selects the nearest supported manual gain in dB or asks for automatic gain, and verifies frequency, rate, path and manual gain using driver getters. These values reflect driver state. No RF power calibration is implied. Identical serial numbers cannot disambiguate receivers. Recheck the selected index after reconnecting hardware.

For a [Nooelec NESDR SMArt v5](https://support.nooelec.com/hc/en-us/articles/10470422657047-NESDR-SMArt-v5-FAQ), try the Q direct-sampling path for HF and a suitable HF antenna. Direct sampling bypasses the tuner, so tuner gain does not apply. Other RTL hardware varies. The station's range checks alone cannot establish whether a particular model has the required input wiring. The RTL adapter requests bias power off when that driver call exists.

### SoapySDR

Set `BANDSHIFT_SOAPY_DLL` to the complete path of the local 64-bit runtime, or install it at `%ProgramFiles%\PothosSDR\bin\SoapySDR.dll`. Install a compatible device module with the runtime. The [Soapy adapter](../native/soapy.hpp) targets the [0.8 C ABI](https://github.com/pothosware/SoapySDR/tree/soapy-sdr-0.8.1/include/SoapySDR). It requires RX channel zero, a 2.4 MS/s stream in complex float format (`CF32`), and successful frequency and sample-rate readback. The worker converts samples to unsigned 8-bit I/Q before analysis and recording. Higher native bit depths are lost.

A filter such as `driver=rtlsdr,serial=00000001` must match one receiver. An empty filter works when exactly one device is found. Allowed selection fields are `driver`, `serial`, `label`, `device`, `index`, `bus` and `addr`. Do not supply antenna-power or other vendor configuration switches. Choose manual gain if the device has no automatic gain mode. Driver-reported overflow or a prolonged stream timeout interrupts capture.

### files and network

- Replay expects interleaved unsigned 8-bit I then Q, 2.4 million complex samples per second, an even byte count and at least 240,000 bytes (50 ms). Set the original recording center in Hz. Audio can tune within ±1.1 MHz while its passband fits the capture. ADS-B uses a centered recording. The station plays one pass at the original rate. Start again to replay.
- An [rtl_tcp](https://github.com/osmocom/rtl-sdr/blob/master/src/rtl_tcp.c) endpoint uses `hostname:port` or `IPv4:port`. The station checks the `RTL0` header and sends rate, frequency and gain requests. It discards the initial data for at least 100 ms and 240,000 sample pairs. The stream has no tuning readback. Use a trusted endpoint because basic `rtl_tcp` has no transport encryption or authentication.
- Demo runs inside the station. It can exercise controls without a DLL or receiver. It supplies no raw I/Q.

## signal path

The spectrum spans the whole 2.4 MHz input. Each 50 ms frame retains per-bin maxima from overlapping 2048-sample Hann windows. Bin 1024 is the original center. Bin spacing is 1171.875 Hz. Readings in dBFS measure digital amplitude relative to a unit complex tone. They cannot directly establish received power in dBm. The display can show several peaks seen at different instants in one frame.

Audio is 48 kHz mono. The worker mixes the channel to baseband, filters and decimates, demodulates, removes audio DC and gates the result using channel power. Filter widths are in Hz. Squelch uses dBFS, so moving the threshold toward zero requires a stronger signal.

| mode | filter width | processing |
| --- | ---: | --- |
| WFM | 50000–200000 | FM discriminator at 240 kHz, 75 µs de-emphasis, 15 kHz mono low-pass |
| NFM | 4000–32000 | FM discriminator with audio low-pass |
| AM | 2000–32000 | envelope and automatic audio leveling |
| USB / LSB | 500–12000 | separate selected sideband starting 200 Hz from carrier |
| CW | 100–4000 | narrow channel, 700 Hz beat note |
| IQ | full spectrum | spectrum only, with optional raw capture |
| ADSB | centered 1090 MHz | [DF17 squitters](https://mode-s.org/1090mhz/), CRC checks and airborne CPR |

Additional decoders read the original samples before audio squelch. Select NFM at one of the following exact frequencies.

| tuning | output |
| --- | --- |
| 161.975, 162.000 or 162.025 MHz | [AIS](https://gpsd.gitlab.io/gpsd/AIVDM.html) on both maritime channels. Valid frame checksums are required. Fields depend on message type. |
| 433.920 MHz | AcuRite 00592TXR tower temperature and humidity. The [wire format](https://www.osengr.org/WxShield/Downloads/Weather-Sensor-RF-Protocols.pdf#page=9) and [channel and identifier layout](https://gist.github.com/rct/b144c4c873aaa469545b06052c8f4136) define the pulse and frame checks. Other 433 MHz devices may use entirely different protocols. |

## worker interface

The station launches the private worker. Use the station CLI for normal operation. A driver diagnostic that enumerates devices only is shown below.

~~~powershell
.\dist\bin\bandshift-dsp.exe --source rtl --dll "$env:BANDSHIFT_RTL_DLL" --list
~~~

- `--source stdin` reads UC8 sample pairs until EOF. `--freq` is the requested station frequency in Hz and `--offset` is its signed distance in Hz from the recording center.
- `--source rtl` accepts `--dll`, `--index`, `--serial`, and `--direct 0` or `--direct 2` for the Q branch. `--source soapy` accepts `--dll` and `--args`. Both hardware paths require a piped stdin during capture. Write `freq 94900000` followed by a newline to retune, or `stop` followed by a newline to exit. A successful retune flushes partial output and resets filters and decoder state.
- `--mode`, `--bandwidth`, `--squelch` and `--gain` select reception settings. Gain accepts `auto` or dB. `--iq` includes raw sample blocks. At 4.8 MB/s, a minute of raw capture uses 288 MB before metadata.
- Stdout is newline-delimited JSON. Control messages use `device`, `ready`, `tuned` and `error`. `spectrum.bins` carries 2048 base64-encoded bytes mapping 0…255 to −128…0 dBFS. `audio.pcm` carries base64 signed 16-bit little-endian mono PCM in blocks up to 20 ms. `iq.data` carries up to 65,536 complex samples per block. Decoder message types are `adsb`, `ais` and `sensor`. Drain output continuously to avoid blocking capture.
