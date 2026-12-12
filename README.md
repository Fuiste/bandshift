# bandshift

a receive-only radio workstation. **design review 01** · working name · no release yet.

[open the console](design/index.html) locally in a chromium browser. no installation or server. the plots, receivers, readings, aircraft, memories and recordings are examples. the preview makes no network requests, plays no audio, touches no radio and forgets changes on reload.

## take a lap

1. **receiver** · start on [kuow at 94.9](https://www.kuow.org/stream). drag the dial, click a peak, or press `f` to enter a frequency. try a shortwave memory to see the input path change. freeze the plot independently of audio. start a recording, then save the last 30 seconds.
2. **flights** · select a plane over puget sound. inspect its speed, altitude and track, then pin the observation. press **start ads-b**. cancel once to keep recording. accept to close the clip and switch the tuner. restore the previous channel when done.
3. **signal hunt** · inspect the 433 mhz sample. raise the minimum signal-to-noise ratio, select a burst and compare its interval with other candidates. log the find or take it to the receiver. the pattern alone doesn't identify the transmitter.
4. **lab** · choose a field experiment. each plate gives a starting frequency, antenna and intended result. **try frequency** opens the receiver. the six decoder workflows are proposals.
5. **logbook** · return to a saved frequency or jump to its aircraft. a saved marker describes an observation. a future i/q file would allow demodulating it again.

press `1`–`5` to navigate, `ctrl+k` for commands or `?` for shortcuts. the input selector also has example soapysdr and network profiles. switch to the remote profile and try ads-b to test a capability mismatch.

## review decisions

- one persistent receiver and five workspaces. changing workspace never changes what the antenna is receiving.
- ivory carries the current reading. slate holds context and history. orange marks selection, passband and actions. labels, cursor geometry and the active tab rule carry the same distinctions without color.
- the [station design](design/station.md) specifies the functional core, effect v4 boundary, cli, receiver ownership, failure handling and proposed performance checks.

the mock is a disposable interaction model. it uses a pure transition function plus a small browser interpreter to make the decisions reviewable before implementing the station.

## provenance

original interface, icons and lab plates. [map credits](design/sound.js) cover generalized usgs data. relief, textures, aircraft and pulse trains are illustrative. bundled fonts carry their licenses for [anton](design/fonts/anton-OFL.txt), [barlow](design/fonts/barlow-OFL.txt) and [source code pro](design/fonts/sourcecodepro-OFL.txt).

the example input path follows [nooelec’s v5 faq](https://support.nooelec.com/hc/en-us/articles/10470422657047-NESDR-SMArt-v5-FAQ). field references include the [coast guard channel table](https://navcen.uscg.gov/us-vhf-channel-information) and [pacific weather fax schedule](https://ocean.weather.gov/shtml/pacsch.php/1000). suggested frequencies do not imply current reception or an active broadcast.
