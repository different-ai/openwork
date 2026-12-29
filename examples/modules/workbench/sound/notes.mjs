import { listAll, z, id, caption, pack, provide, fields, write, check, version, current, person } from "../contracts.mjs"
import { files } from "../assets.mjs"

const note = z.string().trim().min(1).max(32768)
const visible = (ctx, { key }) => current(ctx, "notes", key).value.owner === ctx.identity.actor
export const daybook = pack("daybook", {
  audio: fields("Describe the local recording format", {}, () => ({ rate: 48_000, seconds: 60, tracks: 2 })),
  save: write("Save a private note without the recording", { ...version, title: caption, text: note, duration: z.int().min(0).max(3600) },
    (ctx, { key, revision, text, title, duration }) => {
      person(ctx)
      const row = ctx.put("notes", key, revision, { owner: ctx.identity.actor, title, text, duration, updated: ctx.now })
      return { key, revision: row.revision }
    }, { only: (ctx, input) => !ctx.get("notes", input.key) || visible(ctx, input) }),
  open: fields("Read my saved note", { key: id }, (ctx, { key }) => current(ctx, "notes", key), { only: visible }),
  list: fields("Find my notes", { q: z.string().max(200).default("") }, (ctx, { q }) =>
    listAll(ctx, "notes").filter(item => item.value.owner === ctx.identity.actor && item.value.text.toLowerCase().includes(q.toLowerCase()))
      .map(({ key, value: { title, duration, updated } }) => ({ key, title, duration, updated }))
      .sort((a, b) => b.updated - a.updated)),
  transcribe: provide("Transcribe one short WebM clip on the local machine", {
    clip: z.string().max(720000).base64(),
  }, (ctx, { clip }) => ctx.invoke("speech", { clip }), {
    only: ctx => ctx.identity.kind === "person" && ctx.rules.localSpeech === true, cache: false,
  }),
  mark: write("Mark a moment after a local gesture", { source: z.literal("double-clap") }, ctx => {
    person(ctx)
    const key = ctx.identity.actor
    const last = ctx.get("marks", key)
    check(!last || ctx.now - last.value.at >= 2000, "cooldown", "Please wait before marking the next moment.", 429)
    return ctx.put("marks", key, last?.revision ?? 0, { at: ctx.now, source: "double-clap" })
  }),
})

export function bindSpeech(host, org, config) {
  return host.bind(org, "daybook", "speech", localSpeech(config))
}

export function localSpeech(config) {
  const { port, token } = z.strictObject({ port: z.int().min(1024).max(65535), token: z.string().regex(/^[\w-]{32,256}$/) }).parse(config)
  return async ({ clip }, { signal } = {}) => {
    const bytes = Buffer.from(clip, "base64")
    try {
      check(bytes.length > 40 && bytes.readUInt32BE(0) === 0x1a45dfa3, "invalid_clip")
      const reply = await fetch("http://127.0.0.1:" + port + "/v1/transcribe", {
        method: "POST", redirect: "error", signal: AbortSignal.any([AbortSignal.timeout(22_000), ...(signal ? [signal] : [])]),
        headers: { "Content-Type": "audio/webm", Authorization: "Bearer " + token }, body: bytes,
      })
      check(reply.ok, "speech_failed", "Transcription failed. Your local recording is still available.", 502)
      const value = z.strictObject({ text: note }).parse(await reply.json())
      check(!value.text.includes(token), "bad_transcript")
      return value
    } finally { bytes.fill(0) }
  }
}

export function soundAssets() {
  return files({
    "/daybook": "web/daybook.html", "/daybook.mjs": "web/daybook.mjs", "/daybook-view.mjs": "web/daybook-view.mjs",
    "/sound/input.mjs": "sound/input.mjs", "/sound/gesture.mjs": "sound/gesture.mjs",
    "/forma.mjs": "web/forma.mjs", "/viewers.mjs": "web/viewers.mjs",
    "/readers.mjs": "sound/readers.mjs", "/effects.mjs": "sound/effects.mjs", "/render-mix.mjs": "sound/render.mjs",
    "/mixer": "web/mixer.html", "/mixer.mjs": "web/mixer.mjs", "/sound.css": "web/sound.css",
    "/input.mjs": "sound/input.mjs", "/tap.mjs": "sound/tap.mjs", "/pcm.mjs": "sound/pcm.mjs",
    "/gesture.mjs": "sound/gesture.mjs", "/client.mjs": "../../../packages/module-host/client.mjs",
    "/base.css": "web/base.css", "/access.mjs": "web/access.mjs",
  })
}
