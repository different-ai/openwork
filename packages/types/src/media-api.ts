export type MediaSourceKind = "microphone" | "camera" | "screen" | "tabAudio" | "appAudio"
export type MediaFailure = "undeclared" | "unsupported" | "gesture" | "busy" | "cancelled" | "denied" | "missing" | "unavailable" | "revoked"
export type MediaLease = { ok: true; stream: typeof globalThis extends { MediaStream: { prototype: infer T } } ? T : never; signal: AbortSignal; release(): void }
export type MediaResult = MediaLease | { ok: false; reason: MediaFailure; message: string }
export type MediaAccess = {
  available(source: MediaSourceKind): boolean
  request(source: MediaSourceKind, options?: { signal?: AbortSignal }): Promise<MediaResult>
}
