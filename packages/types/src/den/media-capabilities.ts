const extensions = new Map([
  ["wav", "audio/wav"], ["mp3", "audio/mpeg"], ["flac", "audio/flac"], ["ogg", "audio/ogg"],
  ["m4a", "audio/m4a"], ["mp4", "video/mp4"], ["mov", "video/quicktime"], ["webm", "video/webm"],
])

export function recordingMime(filename: string): string | undefined {
  const suffix = /\.([a-z0-9]+)$/i.exec(filename)?.[1]
  return suffix ? extensions.get(suffix.toLowerCase()) : undefined
}

export const transcriptionWavLimit = 44 + 16_000 * 2 * 30

/** Canonical mono 16 kHz PCM16. The host and Gateway must agree on the approved clip. */
export function transcriptionDurationMs(bytes: Uint8Array): number | null {
  const size = bytes.byteLength - 44
  if (size < 2 || size % 2 || bytes.byteLength > transcriptionWavLimit) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const u16 = (offset: number) => view.getUint16(offset, true)
  const u32 = (offset: number) => view.getUint32(offset, true)
  const tag = (offset: number, value: string) => [...value].every((char, index) => bytes[offset + index] === char.charCodeAt(0))
  if (!tag(0, "RIFF") || u32(4) !== bytes.byteLength - 8 || !tag(8, "WAVEfmt ") || u32(16) !== 16
    || u16(20) !== 1 || u16(22) !== 1 || u32(24) !== 16_000 || u32(28) !== 32_000
    || u16(32) !== 2 || u16(34) !== 16 || !tag(36, "data") || u32(40) !== size) return null
  return Math.ceil(size / 32)
}

export type MediaCapabilities = {
  audio: string[]
  video: string[]
  protocol: "responses" | "vertex" | null
}

function inputFormats(modalities: unknown): Set<string> {
  const input = typeof modalities === "object" && modalities && "input" in modalities ? modalities.input : undefined
  return new Set(Array.isArray(input) ? input.filter((item): item is string => typeof item === "string") : [])
}

export function resolveMediaCapabilities(input: { npm: unknown; upstreamModelId: unknown; modalities: unknown; modelType?: unknown }): MediaCapabilities {
  const id = typeof input.upstreamModelId === "string" ? input.upstreamModelId : ""
  const output = input.modalities && typeof input.modalities === "object" && "output" in input.modalities ? input.modalities.output : undefined
  if ((input.modelType != null && input.modelType !== "chat") || (Array.isArray(output) && !output.includes("text"))
    || /(?:^|-)(?:embedding|live|realtime|tts|image|robotics|transcribe|whisper)(?:-|$)/.test(id)) return { protocol: null, audio: [], video: [] }
  const declared = inputFormats(input.modalities)
  const supported = (kind: string, formats: string[]) => formats.filter(mime => declared.has(kind) || declared.has(mime)
    || (mime === "audio/mpeg" && declared.has("audio/mp3")) || (mime === "audio/wav" && declared.has("audio/x-wav")))
  const google = input.npm === "@ai-sdk/google-vertex" || input.npm === "@ai-sdk/google"
  if (google && /^(?:publishers\/google\/models\/)?gemini-[\w.-]+$/.test(id)) {
    const formats = Array.from(extensions.values())
    const audio = supported("audio", formats.filter(mime => mime.startsWith("audio/")))
    const video = supported("video", formats.filter(mime => mime.startsWith("video/")))
    if (audio.length || video.length) return { protocol: "vertex", audio, video }
  }
  if (input.npm === "@ai-sdk/openai" && /^gpt-\d/.test(id)) {
    const videoRead = id === "gpt-6.3-astra"
    const audioFormats = ["audio/mpeg", "audio/wav"]
    const audio = videoRead && input.modalities == null ? audioFormats : supported("audio", audioFormats)
    const video = videoRead ? ["video/mp4", "video/quicktime", "video/webm"] : []
    if (audio.length || video.length) return { protocol: "responses", audio, video }
  }
  return { protocol: null, audio: [], video: [] }
}
