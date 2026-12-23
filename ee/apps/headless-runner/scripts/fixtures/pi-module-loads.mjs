import { appendFileSync } from "node:fs"
import { registerHooks } from "node:module"

const path = process.env.PI_MODULE_LOAD_LOG
if (!path) throw new Error("missing module load log")
registerHooks({
  load(url, context, nextLoad) {
    if (/\/@earendil-works\/|\/(?:engine|node-host)-[A-Z0-9]+\.js$/.test(url)) appendFileSync(path, `${url}\n`)
    return nextLoad(url, context)
  },
})
