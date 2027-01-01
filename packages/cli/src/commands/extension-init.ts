import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { oneArg, type Context } from "../context.ts"
import { extensionTypes } from "../extension-source.ts"
import starterFiles from "../extension-starter-files.json" with { type: "json" }
import { CliError } from "../io.ts"
import { emit } from "../output.ts"

const packaged = import.meta.resolve("#extension-schema") === new URL("../extension-schema.ts", import.meta.url).href
const root = new URL(packaged ? "../../shared-notes/" : "../../../../examples/modules/shared-notes/", import.meta.url)

export function init(context: Context) {
  const directory = resolve(oneArg(context, "project directory"))
  const { dryRun } = context.flags
  const files: { name: string; source: string }[] = starterFiles.map(name => ({ name, source: readFileSync(new URL(name, root), "utf8") }))
  files.push({ name: "openwork.d.ts", source: extensionTypes() })
  try {
    const current = lstatSync(directory, { throwIfNoEntry: false })
    if (current && (!current.isDirectory() || readdirSync(directory).length)) {
      throw new CliError("extension_output", "Choose an empty directory or a new folder. Existing files are never overwritten.")
    }
    if (!dryRun) {
      if (!current) mkdirSync(directory, { mode: 0o700 })
      for (const { name, source } of files) writeFileSync(join(directory, name), source, { flag: "wx", mode: 0o600 })
    }
  } catch (cause) {
    if (cause instanceof CliError) throw cause
    throw new CliError("extension_output", "Choose a writable, empty or new directory. Check any files created before the error.")
  }
  const result = { directory, files: files.map(item => item.name), dryRun }
  emit(context.io, context.json, result, (dryRun ? "Would create" : "Created") + " Shared notes in " + directory +
    (dryRun ? "\n" + result.files.join("\n") : "\nRun npm test in the project, then openwork extensions build . --out release.json and openwork extensions review release.json."))
}
