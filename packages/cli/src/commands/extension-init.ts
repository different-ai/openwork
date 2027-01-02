import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { basename, join, resolve } from "node:path"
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
  const id = basename(directory).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^[^a-z]+/, "").slice(0, 64).replace(/-$/, "")
  if (!id) throw new CliError("extension_output", "Name the folder after your extension, starting with a letter. For example, team-notes.")
  const name = id.charAt(0).toUpperCase() + id.slice(1).replaceAll("-", " ")
  const files: { name: string; source: string }[] = starterFiles.map(file => ({
    name: file, source: readFileSync(new URL(file, root), "utf8").replaceAll("shared-notes", id).replaceAll("Shared notes", name),
  }))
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
  emit(context.io, context.json, result, (dryRun ? "Would create" : "Created") + " " + name + " in " + directory +
    (dryRun ? "\n" + result.files.join("\n") : "\nRun npm test in the project, then openwork extensions build . --out release.json and openwork extensions review release.json."))
}
