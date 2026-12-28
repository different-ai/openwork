import { parseArgs } from "node:util"
import { review, publish } from "./build.mjs"
import { eject, changes } from "./eject.mjs"

const { values, positionals: [command, path, dest] } = parseArgs({
  allowPositionals: true,
  options: { approve: { type: "string" }, out: { type: "string" }, id: { type: "string" } },
})

async function run() {
  if (command === "eject") return eject(path, dest, values.id)
  if (command === "diff") return changes(path)
  if (command === "review" || command === "build") {
    const result = await review(path)
    if (command === "review") return { ...result.metadata, digest: result.digest }
    await publish(result, values.approve, values.out)
    return { directory: values.out, digest: result.digest }
  }
  throw new Error("Use review <deployment>, build <deployment> --approve <digest> --out <directory>, eject <target> <folder>, or diff <folder>.")
}

try { console.log(JSON.stringify(await run(), null, 2)) }
catch (error) { console.error(error.message); process.exitCode = 1 }
