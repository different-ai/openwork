import { id, z, pack, provide, rev, check } from "../contracts.mjs"

export const object = z.enum(["Flute", "Pebble"])
export const light = z.enum(["window", "amber", "moon"])
const target = { scene: id, object, revision: rev }
const action = (title, schema, action) => provide(title, schema, (ctx, input) =>
  ctx.invoke("blender", { ...input, action }), { cache: false })

export const lighting = pack("lighting", {
  inspect: action("Inspect the active object and scene revision", {}, "inspect"),
  select: action("Select one of the studio objects", { object }, "select"),
  compare: action("Compare window, amber and moon lighting", target, "compare"),
  apply: action("Apply a lighting preview to this selection", { ...target, preview: id, light }, "apply"),
})

export function bindScene(host, org, member, worker) {
  return host.bind(org, "lighting", "blender", (data, identity) => {
    check(identity.kind === "person" && member === identity.actor, "device_owner", "Only the device owner can use this scene.")
    return worker.send(data)
  }, { readOnly: data => data.action === "inspect" })
}
