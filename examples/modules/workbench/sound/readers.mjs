import { rate, maxFrames } from "./pcm.mjs"

const maxBytes = 32_000_000
const known = [
  { id: "forma", label: "FORMA editor", types: ["forma", "wav"] },
  { id: "code", label: "Source viewer", types: ["txt", "md", "js", "mjs", "ts", "json", "csv", "py", "log"] },
  { id: "details", label: "File details", types: ["*"] },
  { id: "link", label: "Link details", types: ["https"] },
  { id: "browser", label: "Browser", types: ["https"] },
]

export function describe(source) {
  if (typeof source === "string") {
    const value = new URL(source)
    if (value.protocol !== "https:" || value.username || value.password) throw new Error("Choose an HTTPS link without credentials.")
    return { type: "https", link: value }
  }
  if (!source?.name || typeof source.size !== "number") throw new Error("Choose a file first.")
  const ext = /\.([a-z0-9]{1,16})$/i.exec(source.name)?.[1].toLowerCase()
  return { type: ext === "https" ? "other" : ext ?? "other", file: source }
}

export function handlers(storage, { org, actor, app }) {
  const prefix = JSON.stringify([org, actor, app, "viewers-v1"])
  const get = key => storage.getItem(prefix + key)
  const set = (key, value) => value ? storage.setItem(prefix + key, value) : storage.removeItem(prefix + key)
  const installed = () => !get(":disabled")
  const choices = type => known.filter(item => (item.id !== "forma" || installed()) &&
    (item.types.includes(type) || (type !== "https" && item.types.includes("*"))))
  function resolve(type, choice) {
    const eligible = choices(type)
    const selected = eligible.find(item => item.id === (choice ?? get(type)))
    if (choice && !selected) throw new Error("Choose an installed viewer for this type.")
    return selected ?? eligible.find(item => ["details", "link"].includes(item.id))
  }
  return {
    choices, resolve, installed,
    remember(type, choice) { set(type, resolve(type, choice).id) },
    install(on) {
      set(":disabled", on ? null : "yes")
      if (!on) for (const type of ["wav", "forma"]) if (get(type) === "forma") set(type, null)
    },
  }
}

function encode(audio) {
  const bytes = new Uint8Array(audio.length * 4)
  const sample = new DataView(bytes.buffer)
  for (let i = 0; i < audio.length; i++) sample.setFloat32(i * 4, audio[i], true)
  if (bytes.toBase64) return bytes.toBase64()
  let data = ""
  for (let i = 0; i < bytes.length; i += 16384) data += String.fromCharCode(...bytes.subarray(i, i + 16384))
  return btoa(data)
}
function decode(samples) {
  const data = atob(samples)
  const bytes = new Uint8Array(data.length)
  for (let i = 0; i < bytes.length; i++) bytes[i] = data.charCodeAt(i)
  return bytes
}
function valid(ok) {
  if (!ok) throw new Error("This file is not a supported two-track FORMA project.")
}
function object(value, keys) {
  valid(value && typeof value === "object" && Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k)))
}
export function localFile(tracks) {
  return JSON.stringify({ format: "forma@1", rate, tracks: tracks.map(({ name, audio, gain, semitones, vocoder }) =>
    ({ name, samples: audio ? encode(audio) : null, level: Math.round(gain * 100), semitones, vocoder })) })
}
export async function readProject(file) {
  valid(file.size <= maxBytes)
  const value = JSON.parse(await file.text())
  object(value, ["format", "rate", "tracks"])
  valid(value.format === "forma@1" && value.rate === rate && Array.isArray(value.tracks) && value.tracks.length === 2)
  valid(value.tracks.some(track => track?.samples))
  return value.tracks.map((track, i) => {
    object(track, ["name", "samples", "level", "semitones", "vocoder"])
    const { name, samples, level, semitones, vocoder } = track
    valid(name === (i ? "B" : "A") && Number.isInteger(level) && level >= 0 && level <= 100 &&
      Number.isInteger(semitones) && Math.abs(semitones) <= 12 && typeof vocoder === "boolean")
    let audio = null
    if (samples !== null) {
      valid(typeof samples === "string" && samples.length <= (maxFrames + 2048) * 16 / 3 + 4)
      const bytes = Uint8Array.fromBase64 ? Uint8Array.fromBase64(samples) : decode(samples)
      valid(bytes.length > 0 && bytes.length % 4 === 0 && bytes.length <= (maxFrames + 2048) * 4)
      const view = new DataView(bytes.buffer)
      audio = new Float32Array(bytes.length / 4)
      for (let i = 0; i < audio.length; i++) audio[i] = view.getFloat32(i * 4, true)
      valid(audio.every(sample => Number.isFinite(sample) && Math.abs(sample) <= 16))
    }
    return { name, audio, gain: level / 100, semitones, vocoder }
  })
}

export async function readWav(file) {
  if (file.size > maxFrames * 2 + 44) throw new Error("Choose a mono 48 kHz WAV export of up to one minute.")
  const data = new DataView(await file.arrayBuffer())
  const tag = offset => String.fromCharCode(...new Uint8Array(data.buffer, offset, 4))
  if (data.byteLength < 46 || tag(0) !== "RIFF" || tag(8) !== "WAVE" || tag(12) !== "fmt " || data.getUint32(16, true) !== 16 ||
    data.getUint16(20, true) !== 1 || data.getUint16(22, true) !== 1 || data.getUint32(24, true) !== rate ||
    data.getUint16(34, true) !== 16 || tag(36) !== "data" || data.getUint32(40, true) !== data.byteLength - 44 || data.byteLength % 2 !== 0)
    throw new Error("Use a standard mono, 16-bit, 48 kHz WAV export.")
  const audio = Float32Array.from({ length: (data.byteLength - 44) / 2 }, (_, i) => data.getInt16(44 + 2 * i, true) / 32768)
  return ["A", "B"].map(name => ({ name, audio: name === "A" ? audio : null, gain: 1, semitones: 0, vocoder: false }))
}
