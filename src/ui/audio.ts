// Playback belongs to this window. The station continues to capture even when paused.
const RATE = 48000
const HISTORY = RATE * 60
const WINDOW = RATE / 100

// Absolute sample cursors keep wrapping and pausing independent of packet boundaries.
export function audioHistory() {
  const pcm = new Int16Array(HISTORY)
  const peaks = new Uint16Array(HISTORY / WINDOW)
  let tail = 0
  return {
    get first() {
      return Math.max(0, tail - HISTORY)
    },
    get end() {
      return tail
    },
    reset() {
      tail = 0
      peaks.fill(0)
    },
    push(bytes: Uint8Array) {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      for (let n = 0; n + 1 < bytes.length; n += 2) {
        const sample = view.getInt16(n, true)
        const i = tail++ % HISTORY,
          j = Math.floor(i / WINDOW)
        if (i % WINDOW === 0) peaks[j] = 0
        peaks[j] = Math.max(peaks[j]!, Math.abs(sample))
        pcm[i] = sample
      }
    },
    read(start: number, output: Float32Array) {
      for (let n = 0; n < output.length; n++) {
        const i = start + n
        output[n] = i < this.first || i >= tail ? 0 : pcm[i % HISTORY]! / 32768
      }
    },
    peak(start: number, end: number) {
      let peak = 0
      for (
        let i = Math.floor(Math.max(this.first, start) / WINDOW);
        i < Math.min(tail, end) / WINDOW;
        i++
      ) {
        peak = Math.max(peak, peaks[i % peaks.length]!)
      }
      return peak / 32768
    }
  }
}

export function monitor(report: (message: string) => void) {
  const history = audioHistory()
  const scheduled = new Set<AudioBufferSourceNode>()
  let context: AudioContext | undefined,
    output: GainNode | undefined,
    playing = true,
    muted = false,
    volume = 64,
    preview = false
  let next = 0,
    queued = 0,
    live = true
  const position = () =>
    Math.max(history.first, queued - Math.round(Math.max(0, next - (context?.currentTime ?? 0)) * RATE))

  function silence() {
    queued = position()
    next = 0
    for (const node of scheduled) node.stop()
    scheduled.clear()
  }
  function level() {
    if (output && context)
      output.gain.setTargetAtTime(muted || preview ? 0 : volume / 100, context.currentTime, 0.009)
  }
  function activate() {
    if (!context) {
      context = new AudioContext({ sampleRate: RATE })
      output = context.createGain()
      output.connect(context.destination)
      level()
    }
    if (context.state === 'suspended') {
      context.resume().then(feed, (error) => report(error.message))
    }
  }
  function feed() {
    if (!playing || !output || context?.state !== 'running') return
    const now = context.currentTime
    queued = Math.max(history.first, queued)
    // Bound latency after a suspended window or a stalled renderer.
    if (live && history.end - queued > RATE / 2) queued = history.end - RATE / 8
    while (next < now + 0.18 && history.end - queued >= 480) {
      const size = Math.min(history.end - queued, 2400)
      const node = context.createBufferSource()
      node.buffer = context.createBuffer(1, size, RATE)
      history.read(queued, node.buffer.getChannelData(0))
      node.connect(output)
      node.onended = () => scheduled.delete(node)
      scheduled.add(node)
      if (next < now) next = now + 0.045
      node.start(next)
      queued += size
      next += size / RATE
    }
  }
  return {
    get playing() {
      return playing
    },
    get muted() {
      return muted
    },
    get volume() {
      return volume
    },
    get available() {
      return (history.end - history.first) / RATE
    },
    get delay() {
      return live ? 0 : (history.end - position()) / RATE
    },
    get blocked() {
      return playing && context?.state === 'suspended'
    },
    activate,
    push(bytes: Uint8Array) {
      history.push(bytes)
      if (!context && playing) activate()
      feed()
    },
    reset() {
      silence()
      queued = 0
      live = true
      history.reset()
    },
    toggle() {
      playing = !playing
      if (!playing) {
        silence()
        live = false
      } else {
        activate()
        feed()
      }
    },
    preview(active: boolean) {
      preview = active
      level()
    },
    mute() {
      muted = !muted
      level()
    },
    setVolume(value: number) {
      volume = value
      muted = false
      level()
    },
    seek(seconds: number) {
      silence()
      activate()
      playing = true
      live = seconds === 0
      queued = Math.max(history.first, history.end - Math.round(seconds * RATE))
      feed()
    },
    draw(c: CanvasRenderingContext2D, width: number, height: number) {
      const head = Math.floor((1 - this.delay / 60) * (width - 1))
      c.clearRect(0, 0, width, height)
      for (let x = 0; x < width; x += 3) {
        const start = history.end - HISTORY + (HISTORY * x) / width
        const peak = history.peak(start, start + (3 * HISTORY) / width)
        if (start + (3 * HISTORY) / width <= history.first) continue
        const y = Math.max(0.6, Math.sqrt(peak) * height * 0.46)
        c.fillStyle = x < head ? '#a6b9c5' : '#475764'
        c.fillRect(x, height / 2 - y, 1.5, y * 2)
      }
      c.fillStyle = '#ff642b'
      c.fillRect(head - 1, 0, 2, height)
    },
    close() {
      silence()
      context?.close()
    }
  }
}
