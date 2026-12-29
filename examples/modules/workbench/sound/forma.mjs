import { z, id, key, pack, fields, write, check, version, current, person } from "../contracts.mjs"
import { maxFrames } from "./pcm.mjs"

const settings = {
  level: z.int().min(0).max(100),
  semitones: z.int().min(-12).max(12),
  vocoder: z.boolean(),
}
const track = name => z.strictObject({
  name: z.literal(name), ...settings,
  take: z.strictObject({ id: z.uuid(), frames: z.int().min(1).max(maxFrames + 2048) }).nullable(),
})
const tracks = z.tuple([track("A"), track("B")])
function access(ctx, { key }) {
  const project = current(ctx, "mixes", key).value
  const { actor, kind, member } = ctx.identity
  return (kind === "person" && actor === project.owner) ||
    (kind === "agent" && member === project.owner && project.collaborate)
}
function store(ctx, key, revision, mix) {
  return ctx.put("mixes", key, revision, { ...mix, by: ctx.identity.actor }, { editor: ctx.identity.kind })
}
export const forma = pack("forma", {
  save: write("Save a two-track timeline without recordings", { ...version, tracks, collaborate: z.boolean() },
    (ctx, { key, revision, tracks, collaborate }) => {
      person(ctx)
      check(tracks.some(track => track.take), "empty_mix", "Record at least one take.", 400)
      return store(ctx, key, revision, { tracks, collaborate, owner: ctx.identity.actor })
    }, { only: (ctx, input) => ctx.identity.kind === "person" && (!ctx.get("mixes", input.key) || access(ctx, input)) }),
  open: fields("Read the current mix settings", key, (ctx, input) => current(ctx, "mixes", input.key), { only: access }),
  adjust: write("Adjust one existing track without changing its recording", {
    ...version, name: z.enum(["A", "B"]), ...settings,
  }, (ctx, { key, revision, name, ...settings }) => {
    const { value } = current(ctx, "mixes", key)
    const track = value.tracks.find(item => item.name === name)
    check(track.take, "empty_track", "Record a take first.", 409)
    Object.assign(track, settings)
    return store(ctx, key, revision, value)
  }, { only: access }),
})
