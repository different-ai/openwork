import { readFile, writeFile } from "node:fs/promises"
import { dirname, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const [checkout, output] = process.argv.slice(2)
if (!checkout || !output) throw new Error("Use with-transcript.mjs <Whisper Web checkout> <new deployment file>.")
const sample = fileURLToPath(new URL("deployment.json", import.meta.url))
const config = JSON.parse(await readFile(sample, "utf8"))
const root = dirname(resolve(output))
const locate = dir => relative(root, resolve(dirname(sample), dir)) || "."
for (const app of config.apps) app.modules = app.modules.map(locate)
config.services = config.services.map(locate)
config.apps.find(app => app.id === "office").modules.push(relative(root, resolve(checkout)) || ".")
await writeFile(output, JSON.stringify(config, null, 2) + "\n", { flag: "wx" })
