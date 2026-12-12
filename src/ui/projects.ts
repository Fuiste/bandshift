export const projects = (
  [
    [
      'Ship traffic',
      'AIS',
      161975000,
      'NFM',
      'Read vessel reports on the sound.',
      'Start with the two marine AIS channels, 161.975 and 162.025 MHz. The station listens on both channels. Watch for MMSI, position and course reports from nearby vessels.',
      'VHF vertical',
      'Vessel reports'
    ],
    [
      'Weather fax',
      'WEFAX',
      8680100,
      'USB',
      'Pull a weather chart out of shortwave noise.',
      'For the 8682 kHz broadcast, set USB 1.9 kHz below center. Align the slant from the sync pulses and save a strip of the chart.',
      'HF wire',
      'Chart image'
    ],
    [
      'Satellite pass',
      'ORBIT',
      145800000,
      'NFM',
      'Follow the frequency drift across a pass.',
      'Choose an active amateur downlink and verify the next pass. Compare its predicted Doppler shift with the signal trace.',
      'VHF antenna',
      'Peak offset trace'
    ],
    [
      'Weather sensors',
      'ISM',
      433920000,
      'NFM',
      'Find the heartbeat of your weather station.',
      'Watch the burst interval from your own sensor. Check decoded temperature and humidity against the readings on its display.',
      'UHF whip',
      'Sensor readings'
    ],
    [
      'Hydrogen line',
      'H I',
      1420405752,
      'USB',
      'Trace galactic hydrogen at 21 cm.',
      'Use a dish or horn, filter and low-noise amplifier. Integrate spectra on and off the galactic plane, then compare the profiles.',
      'L-band front end',
      'Averaged spectrum'
    ],
    [
      'Shortwave log',
      'DX',
      9580000,
      'AM',
      'Build a listening log across the 31 m band.',
      'Tune across 9.4–9.9 MHz after sunset. Record a station ID and compare the same channel on a different night.',
      'HF wire',
      'Audio & notes'
    ]
  ] as const
).map(([name, code, hz, mode, goal, steps, antenna, result], id) => ({
  name,
  code,
  hz,
  mode,
  goal,
  steps,
  antenna,
  result,
  id
}))
