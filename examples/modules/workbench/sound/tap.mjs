import { DoubleClap } from "./gesture.mjs"

class InputTap extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super()
    this.settings = processorOptions
    this.buffer = new Float32Array(1024)
    this.length = 0
    this.offset = 0
    this.detector = new DoubleClap()
  }
  process(inputs, outputs) {
    const samples = inputs[0][0]
    if (!samples || currentFrame + samples.length <= this.settings.start) return true
    let peak = 0, energy = 0
    for (let i = Math.max(0, this.settings.start - currentFrame); i < samples.length; i++) {
      const value = samples[i]
      if (this.settings.monitor) outputs[0][0][i] = value * .35
      if (this.settings.mode === "gesture") {
        peak = Math.max(peak, Math.abs(value))
        energy += value * value
        continue
      }
      if (this.length === 0) this.offset = currentFrame + i - this.settings.start
      this.buffer[this.length++] = value
      if (this.length === this.buffer.length) {
        this.port.postMessage({ offset: this.offset, samples: this.buffer }, [this.buffer.buffer])
        this.buffer = new Float32Array(1024)
        this.length = 0
      }
    }
    if (this.settings.mode === "gesture" && this.detector.observe(currentTime, Math.sqrt(energy / samples.length), peak)) {
      this.port.postMessage({ time: currentTime, trigger: "double-clap" })
    }
    return true
  }
}
registerProcessor("openwork-tap", InputTap)
