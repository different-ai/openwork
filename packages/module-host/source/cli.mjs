import { parseArgs } from "node:util"
import { review, publish } from "./build.mjs"
import { eject, changes, upgrade, restore } from "./eject.mjs"

const { values, positionals: [command, path, dest, ...extra] } = parseArgs({
  allowPositionals: true,
  options: {
    approve: { type: "string" }, out: { type: "string" }, id: { type: "string" },
    resolved: { type: "string", multiple: true }, edit: { type: "string" },
  },
})

async function run() {
  if (extra.length || (dest && !["eject", "restore"].includes(command))) throw new Error("Unexpected source command arguments.")
  if (values.resolved && command !== "upgrade") throw new Error("Use --resolved only with upgrade.")
  if (values.edit !== undefined && command !== "eject") throw new Error("Use --edit only with eject.")
  if (command === "eject") return eject(path, dest, values.id, values.edit)
  if (command === "diff") return changes(path)
  if (command === "upgrade") {
    const result = await upgrade(path, { resolved: values.resolved })
    if (!result.applied) process.exitCode = 2
    return result
  }
  if (command === "restore") return restore(path, dest)
  if (command === "review" || command === "build") {
    const result = await review(path)
    if (command === "review") return { ...result.metadata, digest: result.digest }
    await publish(result, values.approve, values.out)
    return { directory: values.out, digest: result.digest }
  }
  throw new Error("Use review <deployment>, build <deployment> --approve <digest> --out <directory>, eject <target> <new-folder> [--id package-id] [--edit mode], diff <folder>, upgrade <folder> [--resolved <acceptLocal>], or restore <folder> [file].")
}

try { console.log(JSON.stringify(await run(), null, 2)) }
catch (error) { console.error(error.message); process.exitCode = 1 }
