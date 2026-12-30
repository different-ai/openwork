// The browser owns the tracks. Release is synchronous, including during permission and worklet startup.
export function capture(tap = "/tap.mjs") {
  let epoch = 0, active = null
  function stop() {
    ++epoch
    const prior = active
    active = null
    clearTimeout(prior?.timer)
    try { prior?.finish?.() } finally {
      prior?.stream?.getTracks().forEach(track => track.stop())
      if (prior?.context) void prior.context.close()
    }
  }
  async function start(configure, { clock = false, seconds = 120, onEnd } = {}) {
    stop()
    const session = { generation: epoch }
    active = session
    const current = () => active === session && epoch === session.generation
    const ended = () => { if (current()) { stop(); onEnd?.() } }
    session.timer = setTimeout(ended, seconds * 1000)
    try {
      if (clock) {
        session.context = new AudioContext({ sampleRate: 48000 })
        await session.context.resume()
        if (!current()) return
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: {
        channelCount: 1, autoGainControl: false, echoCancellation: false, noiseSuppression: false,
      } })
      if (!current()) { stream.getTracks().forEach(track => track.stop()); return }
      session.stream = stream
      stream.getTracks().forEach(track => track.addEventListener("ended", ended, { once: true }))
      if (clock) await session.context.audioWorklet.addModule(tap)
      if (!current()) return
      session.finish = configure({ stream, context: session.context, current, ended })
      if (current()) return session
    } catch (error) {
      if (!current()) return
      stop()
      throw error
    }
  }
  return { stop, start, get active() { return Boolean(active) } }
}

export function attachTap({ context, stream, current, ended }, mode, onFrame, at = 0, monitor = false) {
  const source = context.createMediaStreamSource(stream)
  const node = new AudioWorkletNode(context, "openwork-tap", {
    numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
    processorOptions: { start: Math.round(at * context.sampleRate), mode, monitor },
  })
  node.port.onmessage = event => { if (current()) onFrame(event.data) }
  node.onprocessorerror = ended
  source.connect(node).connect(context.destination)
  return () => { node.port.close(); source.disconnect(); node.disconnect() }
}
