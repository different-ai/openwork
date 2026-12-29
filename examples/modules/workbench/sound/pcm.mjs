export const rate = 48_000
export const maxFrames = 60 * rate

export function assemble(chunks) {
  const length = Math.max(0, ...chunks.map(chunk => chunk.offset + chunk.samples.length))
  if (length > maxFrames + 2048) throw new Error("This take is too long.")
  const audio = new Float32Array(length)
  for (const { offset, samples } of chunks) audio.set(samples, offset)
  return audio
}

export function mix(tracks) {
  const length = Math.max(...tracks.map(t => t.audio?.length ?? 0))
  const output = new Float32Array(length)
  for (const { audio, gain } of tracks) {
    if (!audio) continue
    for (let i = 0; i < audio.length; i++) output[i] += audio[i] * gain
  }
  for (let i = 0; i < length; i++) output[i] = Math.max(-1, Math.min(1, output[i]))
  return output
}

export function play(context, samples, at) {
  if (!samples.length) return
  const buffer = context.createBuffer(1, samples.length, rate)
  buffer.copyToChannel(samples, 0)
  const source = context.createBufferSource()
  source.buffer = buffer
  source.connect(context.destination)
  source.start(at)
  return source
}

export function wav(samples) {
  const size = samples.length * 2
  const bytes = new DataView(new ArrayBuffer(44 + size))
  const tag = (index, text) => { for (const char of text) bytes.setUint8(index++, char.charCodeAt(0)) }
  tag(0, "RIFF")
  bytes.setUint32(4, 36 + size, true)
  tag(8, "WAVEfmt ")
  bytes.setUint32(16, 16, true)
  bytes.setUint16(20, 1, true)
  bytes.setUint16(22, 1, true)
  bytes.setUint32(24, rate, true)
  bytes.setUint32(28, rate * 2, true)
  bytes.setUint16(32, 2, true)
  bytes.setUint16(34, 16, true)
  tag(36, "data")
  bytes.setUint32(40, size, true)
  for (let i = 0; i < samples.length; i++) bytes.setInt16(44 + i * 2, Math.round(32767 * Math.max(-1, Math.min(1, samples[i]))), true)
  return bytes.buffer
}
