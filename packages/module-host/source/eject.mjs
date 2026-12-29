import { execFile } from "node:child_process"
import { constants } from "node:fs"
import { link, lstat, mkdir, mkdtemp, open, readFile, rename, rm, unlink, writeFile } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { promisify } from "node:util"
import { author } from "./build.mjs"
import { sha } from "./release.mjs"
import { renderers } from "./renderers.generated.mjs"

const run = promisify(execFile)
const json = data => JSON.stringify(data, null, 2) + "\n"
const metadata = "upstream.json"
const manifest = "openwork.json"
const microphone = "composer.button.voice"
const micEntry = 'import type { ClientFeatures } from "@openwork/ui/modules"\nimport { Microphone } from "./Microphone"\n\nexport default { voice: { microphone: { render: Microphone } } } satisfies ClientFeatures\n'

function layout(path, name, renderer, filename) {
  const file = name + ".tsx"
  const edit = path.split(".").reduceRight((child, key) => "{ " + key + ": " + child + " }", "{ render: " + name + " }")
  return {
    id: "my-" + filename, name: "My " + path.replaceAll(".", " "), file, version: "1.0.0",
    peers: { "@openwork/ui": "workspace:*", react: "^18 || ^19" },
    client: 'import type { ClientFeatures } from "@openwork/ui/modules"\n' +
      'import { ' + renderer + ' as ' + name + ' } from "./' + name + '"\n\n' +
      'export default { layout: { ui: ' + edit + ' } } satisfies ClientFeatures\n',
    async files() {
      const url = new URL("../../ui/src/react/modules/" + filename + ".tsx", import.meta.url)
      return { [file]: (await readFile(url, "utf8")).replace('from "./part-contract"', 'from "@openwork/ui/modules"') }
    },
  }
}

function standalone(path, body) {
  const file = "Renderer.tsx"
  const target = path.split(".").reduceRight((child, key) => "{ " + key + ": " + child + " }", "{ render: Renderer }")
  const id = "my-" + path.replaceAll(".", "-").replace(/[A-Z]/g, letter => "-" + letter.toLowerCase())
  const source = 'import type { ReactNode } from "react"\nimport type { PartProps } from "@openwork/ui/modules"\n\n' +
    'export const Renderer: (props: PartProps<' + JSON.stringify(path) + '>) => ReactNode = ' + body + '\n'
  const client = 'import type { ClientFeatures } from "@openwork/ui/modules"\nimport { Renderer } from "./Renderer"\n\n' +
    'export default { appearance: { ui: ' + target + ' } } satisfies ClientFeatures\n'
  return {
    id: id.length <= 64 ? id : id.slice(0, 47) + "-" + sha(path).slice(0, 16),
    name: ("My " + path.replaceAll(".", " ")).slice(0, 90), file, version: "1.0.0",
    peers: { "@openwork/ui": "workspace:*", react: "^18 || ^19" }, client, files: async () => ({ [file]: source }),
  }
}

// Only trusted host code registers targets. Neither a manifest nor a baseline selects a source path.
export const catalog = {
  ...Object.fromEntries(Object.entries(renderers).map(([path, source]) => [path, standalone(path, source)])),
  "app.layout": layout("app.layout", "AppLayout", "appLayout", "app-layout"),
  "app.layout.navigation": layout("app.layout.navigation", "AppNavigation", "appNavigation", "app-navigation"),
  "session.frame": layout("session.frame", "SessionFrame", "sessionFrame", "session-frame"),
  "session.layout": layout("session.layout", "SessionLayout", "sessionLayout", "session-layout"),
  "settings.providers.row": layout("settings.providers.row", "ProviderRow", "providerRow", "provider-row"),
  "library.toolbar.categories.item": layout("library.toolbar.categories.item", "LibraryCategory", "libraryCategory", "library-category"),
  "library.inventory.entry": layout("library.inventory.entry", "LibraryEntry", "libraryEntry", "library-entry"),
  "sidebar.projects.groups.heading": layout("sidebar.projects.groups.heading", "ProjectGroupsHeading", "projectGroupsHeading", "project-groups-heading"),
  [microphone]: {
    id: "my-mic", name: "My microphone", file: "Microphone.tsx", version: "1.0.0",
    peers: { "@openwork/ui": "workspace:*", react: "^18 || ^19" },
    client: micEntry,
    async files() {
      const file = new URL("../../ui/src/react/modules/microphone.tsx", import.meta.url)
      return { "Microphone.tsx": (await readFile(file, "utf8")).replace('from "./contract"', 'from "@openwork/ui/modules"') }
    },
  },
}

async function editFor(path, mode) {
  // Validate against the public inventory. The requested path can never select a file.
  const { describe, example } = await import("../../../scripts/ui-path.mjs")
  const { generate } = await import("../../../scripts/generate-ui-parts.mjs")
  const row = describe(await generate(), [], path).find(item => item.path === path || item.publicId === path)
  if (!row) throw new Error("Unknown UI path. Use pnpm ui:path to find a public target.")
  const source = example(row, mode)
  const file = "Override.tsx"
  const target = row.path + "#" + mode
  const name = "My " + row.path + " " + mode
  const id = ("my-" + row.path + "-" + mode).toLowerCase().replaceAll(".", "-")
  const shape = { path: row.path, mode, host: row.origin.shape, supported: row.modes }
  return {
    id: id.length <= 64 ? id : id.slice(0, 47) + "-" + sha(target).slice(0, 16),
    name: name.slice(0, 90), file, version: "1.0.0",
    peers: { "@openwork/ui": "workspace:*", react: "^18 || ^19" },
    client: 'export { default } from "./Override"\n',
    files: async () => ({ [file]: source, "contract.json": json(shape) }),
  }
}

async function targetFor(target) {
  if (typeof target === "string" && /^[a-z][.a-zA-Z0-9]*#[a-z][a-zA-Z0-9]*$/.test(target)) {
    const [path, mode] = target.split("#")
    return editFor(path, mode)
  }
  if (typeof target !== "string" || !Object.hasOwn(catalog, target)) throw new Error("Unknown eject target. Run pnpm ui:path to find an editable source or choose --edit with a supported field.")
  return catalog[target]
}

function validateNames(names) {
  const seen = new Set([metadata])
  for (const name of names) {
    if (!/^[a-z0-9_][a-z0-9_.-]*\.[a-z0-9]+$/i.test(name) || seen.has(name.toLowerCase())) {
      throw new Error("Invalid or duplicate generated file name.")
    }
    seen.add(name.toLowerCase())
  }
}

function snapshot(target, id, entry, sources) {
  if (typeof id !== "string" || !/^[a-z][a-z0-9-]{0,63}$/.test(id)) throw new Error("Invalid eject package id.")
  const { name, file, version, peers, client, permissions = [] } = entry
  validateNames([manifest, "client.ts", ...Object.keys(sources)])
  if (!Object.hasOwn(sources, file)) throw new Error("Missing primary source file.")
  const spec = { id, name, version: "1.0.0", client: "client.ts", permissions }
  author.parse(spec)
  const files = {}
  for (const [path, source] of Object.entries({ [manifest]: json(spec), "client.ts": client, ...sources })) {
    if (typeof source !== "string") throw new Error("Expected text for " + path)
    files[path] = { source, digest: sha(source) }
  }
  const data = { format: 2, target, id, file, version, peers, files }
  return { ...data, checksum: sha(JSON.stringify(data)) }
}

// macOS exposes its standard temporary roots through /tmp and /var aliases.
async function directory(folder) {
  if (!folder) throw new Error("Provide the source folder.")
  let path = resolve(folder)
  if (process.platform === "darwin" && /^\/(tmp|var)(\/|$)/.test(path)) path = "/private" + path
  const parents = [path]
  while (dirname(parents.at(-1)) !== parents.at(-1)) parents.push(dirname(parents.at(-1)))
  for (const parent of parents.reverse()) {
    if (!(await lstat(parent)).isDirectory()) throw new Error("Refusing symlink or non-directory in source path.")
  }
  return path
}

async function read(dir, file) {
  const path = join(dir, file)
  const info = await lstat(path).catch(error => {
    if (error.code !== "ENOENT") throw error
  })
  if (!info) return null
  if (!info.isFile() || info.nlink !== 1) throw new Error("Refusing symlink, hard link or special file: " + file)
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const bytes = await handle.readFile()
    const text = bytes.toString("utf8")
    if (text.includes("\0") || !bytes.equals(Buffer.from(text))) throw new Error("Expected UTF-8 text in " + file)
    return text
  } finally {
    await handle.close()
  }
}

export async function eject(path, folder, id, edit) {
  if (edit !== undefined && (!path || !edit || path.includes("#") || edit.includes("#"))) throw new Error("Choose one public target and edit.")
  const target = edit === undefined ? path : path + "#" + edit
  const entry = await targetFor(target)
  if (!folder) throw new Error("Use eject <target> <new-folder> [--id package-id].")
  const base = snapshot(target, id ?? entry.id, entry, await entry.files())
  await directory(dirname(resolve(folder)))
  await mkdir(resolve(folder))
  const dir = await directory(folder)
  for (const [file, data] of Object.entries(base.files)) await writeFile(join(dir, file), data.source, { flag: "wx" })
  await writeFile(join(dir, metadata), json(base), { flag: "wx" })
  return { target, files: [...Object.keys(base.files), metadata] }
}

async function load(folder) {
  const dir = await directory(folder)
  const raw = await read(dir, metadata)
  let base = JSON.parse(raw)
  const entry = await targetFor(base?.target)
  const legacy = base.format === undefined
  const invalid = new Error("The source baseline changed.")
  if (legacy) {
    if (base.target !== microphone || base.file !== "Microphone.tsx" || typeof base.source !== "string" || sha(base.source) !== base.digest) throw invalid
    // The original format recorded only the child. Recreate its fixed templates with the installed id.
    const id = JSON.parse(await read(dir, manifest))?.id ?? "my-mic"
    base = snapshot(microphone, id, {
      name: "My microphone", version: "1.0.0", file: "Microphone.tsx", client: micEntry, peers: entry.peers,
    }, { "Microphone.tsx": base.source })
  } else {
    const { checksum, ...data } = base
    if (base.format !== 2 || checksum !== sha(JSON.stringify(data)) || !base.files) throw invalid
  }
  const latest = snapshot(base.target, base.id, entry, await entry.files())
  if (base.file !== latest.file || ![base.file, manifest, "client.ts"].every(file => Object.hasOwn(base.files, file))) throw invalid
  const names = [...new Set([...Object.keys(base.files), ...Object.keys(latest.files)])]
  validateNames(names)
  const local = {}
  for (const file of names) {
    const item = base.files[file]
    if (!Object.hasOwn(latest.files, file) && !entry.retired?.includes(file)) throw new Error("Unrecognized file in source baseline: " + file)
    if (item !== undefined && (typeof item?.source !== "string" || sha(item.source) !== item.digest)) throw invalid
    local[file] = await read(dir, file)
  }
  return { dir, base, latest, local, raw, legacy }
}

function diff(source, text) {
  if (source === text) return null
  const before = source === null ? [] : source.split("\n")
  const after = text === null ? [] : text.split("\n")
  let start = 0
  while (start < before.length && before[start] === after[start]) start++
  let end = 0
  while (end + start < Math.min(before.length, after.length) && before.at(-1-end) === after.at(-1-end)) end++
  return { line: start + 1, removed: before.slice(start, before.length-end), added: after.slice(start, after.length-end) }
}

export async function changes(folder) {
  const { base, latest, local, legacy } = await load(folder)
  const files = {}
  for (const [file, current] of Object.entries(local)) {
    const original = base.files[file]?.source ?? null
    files[file] = {
      base: base.files[file]?.digest ?? null,
      local: diff(original, current),
      upstream: diff(original, latest.files[file]?.source ?? null),
    }
  }
  // Retain the original primary-file fields for existing callers.
  return {
    target: base.target, file: base.file, ...files[base.file], files, legacy,
    version: base.version, latestVersion: latest.version, peers: latest.peers,
    localChanges: Object.keys(files).filter(file => files[file].local),
    upstreamChanges: Object.keys(files).filter(file => files[file].upstream),
  }
}

async function merge(dir, local, base, upstream) {
  const work = await mkdtemp(join(dir, ".openwork-merge-"))
  try {
    const labels = ["local", "base", "upstream"]
    for (const [index, source] of [local, base, upstream].entries()) {
      await writeFile(join(work, labels[index]), source, { flag: "wx" })
    }
    // merge-file reads three ordinary files. No repository, index or remote is used.
    const { stdout } = await run("git", ["merge-file", "--stdout", "--diff3", ...labels], { cwd: work, maxBuffer: 16 * 1024 * 1024 })
    return { source: stdout }
  } catch (error) {
    if (error.code > 0 && error.code <= 127 && error.stdout) return { preview: error.stdout }
    throw error
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

// Stage the entire decision before moving originals. Hard-linking staged files into
// empty slots is exclusive, unlike a rename that might replace a newly created file.
async function commit({ dir, local, raw }, writes) {
  const files = Object.keys(writes)
  if (!files.length) return null
  const work = await mkdtemp(join(dir, ".openwork-stage-"))
  const before = { ...local, [metadata]: raw }
  const moved = [], installed = []
  let backup
  try {
    for (const file of files) await writeFile(join(work, file), writes[file], { flag: "wx" })
    await directory(dir)
    for (const [file, expected] of Object.entries(before)) {
      if (await read(dir, file) !== expected) throw new Error("Source changed during update: " + file)
    }
    backup = await mkdtemp(join(dir, ".openwork-backup-"))
    for (const file of files) {
      if (before[file] !== null) {
        await rename(join(dir, file), join(backup, file))
        moved.push(file)
        if (await read(backup, file) !== before[file]) throw new Error("Source changed during update: " + file)
      }
      await link(join(work, file), join(dir, file))
      installed.push(file)
    }
    if (moved.length) return backup
    await rm(backup, { recursive: true })
    return null
  } catch (error) {
    try {
      for (const file of installed.reverse()) {
        const original = await lstat(join(work, file))
        const current = await lstat(join(dir, file))
        if (current.ino !== original.ino || current.dev !== original.dev) throw error
        await unlink(join(dir, file))
      }
      for (const file of moved) await link(join(backup, file), join(dir, file))
      if (backup) await rm(backup, { recursive: true })
    } catch {
      throw new Error("Update interrupted. Recover originals from " + backup, { cause: error })
    }
    throw error
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

function checkManifest(local, source) {
  const next = author.parse(JSON.parse(source))
  if (!next.permissions.length) return
  const current = local === null ? [] : author.parse(JSON.parse(local)).permissions
  if (next.permissions.some(permission => !current.includes(permission))) throw new Error("Review and add new permissions manually.")
}

export async function upgrade(folder, { resolved = [] } = {}) {
  const state = await load(folder)
  const { base, latest, local, dir } = state
  const pending = new Set(resolved)
  const writes = {}, conflicts = []
  for (const [file, current] of Object.entries(local)) {
    const original = base.files[file]?.source ?? null
    const incoming = latest.files[file]?.source ?? null
    if (original === null && current !== null) conflicts.push({ file, reason: "unowned-file" })
    else if (incoming === null && current !== null) conflicts.push({ file, reason: "upstream-deleted" })
    else if (current === incoming) continue
    else if (current === null && original !== null) conflicts.push({ file, reason: "locally-deleted" })
    else if (original === incoming) continue
    else if (current === original) writes[file] = incoming
    else {
      const result = await merge(dir, current, original, incoming)
      if (result.preview) {
        const acceptLocal = sha(JSON.stringify([base.target, base.id, file, original, current, incoming]))
        if (!pending.delete(acceptLocal)) conflicts.push({ file, reason: "overlap", preview: result.preview, acceptLocal })
      } else if (result.source !== current) writes[file] = result.source
    }
  }
  if (pending.size) throw new Error("Stale or unknown resolution. Review the current conflicts.")
  if (Object.hasOwn(writes, manifest)) {
    try { checkManifest(local[manifest], writes[manifest]) }
    catch (error) { conflicts.push({ file: manifest, reason: "manifest-review", message: error.message }) }
  }
  const result = { target: base.target, version: base.version, latestVersion: latest.version, conflicts }
  if (conflicts.length) return { ...result, applied: false, updated: [] }
  const updated = Object.keys(writes)
  if (state.legacy || base.checksum !== latest.checksum) writes[metadata] = json(latest)
  const backup = await commit(state, writes)
  return { ...result, applied: true, updated, backup }
}

export async function restore(folder, file) {
  const state = await load(folder)
  const { base, local } = state
  const writes = {}
  for (const name of file === undefined ? Object.keys(base.files) : [file]) {
    if (!Object.hasOwn(base.files, name)) throw new Error("Not an owned source file: " + name)
    const source = base.files[name].source
    if (source === local[name]) continue
    if (name === manifest) checkManifest(local[name], source)
    writes[name] = source
  }
  const backup = await commit(state, writes)
  return { target: base.target, restored: Object.keys(writes), backup }
}
