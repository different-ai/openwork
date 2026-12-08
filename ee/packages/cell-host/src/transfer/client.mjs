import { createHash } from "node:crypto"
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { promisify } from "node:util"
import { gzip, gunzip } from "node:zlib"

const compress = promisify(gzip),
  expand = promisify(gunzip)
const hex = /^[0-9a-f]{64}$/
const maxBytes = 256 * 1024 * 1024
class Failure extends Error {}
const fail = (message) => {
  throw new Failure(message)
}
export const safeMessage = (error) => (error instanceof Failure ? error.message : "File or network operation failed.")

/** @param {string} text */
export function parseIds(text) {
  const ids = new Set()
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const s = raw.trim()
    if (!s || s.startsWith("#")) continue
    const m = /^(?:[A-Z_$][\w$]*:)?([\da-f]{64})$/i.exec(s)
    if (!m) fail(`Invalid cell id on line ${index + 1}.`)
    ids.add(m[1].toLowerCase())
  }
  if (!ids.size) fail("No cell ids supplied.")
  return [...ids]
}

/** @param {string[]} args */
export function argumentsFor([command, ...args]) {
  const valueOpts = ["from", "from-token-env", "to", "to-token-env", "ids-file", "out", "in", "concurrency"]
  const flags = ["dry-run", "json", "replace"]
  const opts = Object.create(null)
  if (!["copy", "import", "export", "verify"].includes(command)) fail("Expected copy, export, import or verify.")
  for (let i = 0; i < args.length; i++) {
    const key = args[i].slice(2)
    if (!args[i].startsWith("--") || key in opts) fail("Invalid or repeated option.")
    if (flags.includes(key)) opts[key] = true
    else if (valueOpts.includes(key) && args[i + 1] && !args[i + 1].startsWith("--")) opts[key] = args[++i]
    else fail("Unknown option or missing option value.")
  }
  const sourceLive = command === "copy" || command === "export" || (command === "verify" && !opts.in)
  const required = [
    ...(sourceLive ? ["from", "from-token-env", "ids-file"] : ["in"]),
    ...(command === "export" ? ["out"] : ["to", "to-token-env"]),
  ]
  const allowed = [
    ...required,
    "json",
    "concurrency",
    ...(command === "verify" ? ["ids-file"] : ["dry-run"]),
    ...(["copy", "import"].includes(command) ? ["replace"] : []),
  ]
  for (const k of Object.keys(opts)) if (!allowed.includes(k)) fail(`Option --${k} is not valid for ${command}.`)
  for (const k of required) if (!opts[k]) fail(`Missing --${k}.`)
  const concurrency = Number(opts.concurrency ?? 2)
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) fail("Concurrency must be 1 to 16.")
  for (const end of ["from", "to"].filter((e) => opts[e])) {
    let u
    try {
      u = new URL(opts[end])
    } catch {
      fail("Invalid host URL.")
    }
    if (
      !["http:", "https:"].includes(u.protocol) ||
      u.username ||
      u.password ||
      u.search ||
      u.hash ||
      u.pathname !== "/"
    )
      fail("Expected a host origin without credentials, query or path.")
    opts[end] = u.origin
    if (!/^[A-Z_][A-Z_\d]*$/i.test(opts[`${end}-token-env`])) fail("Expected a token environment variable name.")
  }
  return { command, opts, concurrency }
}

const known = new Set([
  "invalid_id",
  "id_mismatch",
  "cell_too_large",
  "cell_not_empty",
  "digest_mismatch",
  "invalid_archive",
  "unsupported_kv",
  "unsupported_schema",
  "unsupported_value",
  "not_found",
  "unauthorized",
  "transfer_failed",
  "method_not_allowed",
])
function host(origin, token) {
  if (typeof token !== "string" || token.length < 32)
    fail("Required token environment variable is missing or too short.")
  return async (path, body) => {
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await fetch(origin + "/cell-transfer/v1/" + path, {
          method: body ? "PUT" : "GET",
          headers: { authorization: "Bearer " + token, ...(body ? { "content-type": "application/x-ndjson" } : {}) },
          body,
          redirect: "error",
          signal: AbortSignal.timeout(120000),
        })
        if (!r.ok) {
          if (!body && [429, 502, 503, 504].includes(r.status) && attempt < 2) {
            await r.body?.cancel()
            await delay(150 * (attempt + 1))
            continue
          }
          const code = (await r.json().catch(() => ({})))?.error
          fail(`Host returned HTTP ${r.status}${known.has(code) ? " " + code : ""}.`)
        }
        return r
      } catch (e) {
        if (e instanceof Failure) throw e
        if (body || attempt >= 2)
          fail(body ? "Import response unavailable; verify before retrying." : "Could not read host.")
        await delay(150 * (attempt + 1))
      }
    }
  }
}

function inspect(data, id) {
  if (!data.length || data.at(-1) !== 10) fail("Truncated archive.")
  const first = data.indexOf(10),
    last = data.lastIndexOf(10, data.length - 2) + 1
  let header, end
  try {
    header = JSON.parse(data.subarray(0, first))
    end = JSON.parse(data.subarray(last))
  } catch {
    fail("Invalid archive framing.")
  }
  if (header?.type !== "header" || header.version !== 1 || header.id !== id || end?.type !== "end")
    fail("Invalid archive identity or framing.")
  const digest = createHash("sha256").update(data.subarray(0, last)).digest("hex")
  if (digest !== end.digest) fail("Archive digest mismatch.")
  return digest
}

async function manifest(api, id) {
  const r = await api(`cells/${id}/manifest`),
    m = await r.json()
  if (
    m?.version !== 1 ||
    m.id !== id ||
    !hex.test(m.digest) ||
    !Array.isArray(m.tables) ||
    !m.tables.every((t) => Number.isSafeInteger(t.rows) && t.rows >= 0)
  )
    fail("Invalid live manifest.")
  const bytes = Number(r.headers.get("x-cell-transfer-bytes"))
  if (!Number.isSafeInteger(bytes) || bytes <= 0) fail("Missing manifest byte count.")
  return { id, digest: m.digest, rows: m.tables.reduce((n, t) => n + t.rows, 0), tables: m.tables.length, bytes }
}

async function indexOf(dir) {
  let index
  try {
    index = JSON.parse(await readFile(join(dir, "index.json"), "utf8"))
  } catch {
    fail("Missing or invalid archive index.")
  }
  if (index?.version !== 1 || !Array.isArray(index.cells) || !index.cells.length) fail("Invalid archive index.")
  const entries = new Map()
  for (const c of index.cells) {
    if (
      !c ||
      typeof c.id !== "string" ||
      !hex.test(c.id) ||
      entries.has(c.id) ||
      !hex.test(c.digest) ||
      ![c.rows, c.tables, c.bytes].every((n) => Number.isSafeInteger(n) && n >= 0)
    )
      fail("Invalid archive index entry.")
    entries.set(c.id, c)
  }
  return entries
}

async function boundedExport(response, expectedBytes) {
  if (!response.body) fail("Missing export body.")
  let bytes = 0
  const chunks = []
  for await (const chunk of response.body) {
    bytes += chunk.byteLength
    if (bytes > expectedBytes || bytes > maxBytes) fail("Export exceeds declared size; quiesce source writers.")
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, bytes)
}

async function archiveData(dir, c) {
  let data
  try {
    data = await expand(await readFile(join(dir, c.id + ".ndjson.gz")), { maxOutputLength: maxBytes })
  } catch {
    fail("Missing, corrupt or oversized gzip archive.")
  }
  if (data.length !== c.bytes || inspect(data, c.id) !== c.digest) fail("Archive differs from index.")
  return data
}

/** @param {string[]} args */
export async function run(args) {
  const { command, opts, concurrency } = argumentsFor(args)
  const from = opts.from && host(opts.from, process.env[opts["from-token-env"]])
  const to = opts.to && host(opts.to, process.env[opts["to-token-env"]])
  const index = opts.in && (await indexOf(opts.in))
  const ids = opts["ids-file"] ? parseIds(await readFile(opts["ids-file"], "utf8")) : [...index.keys()]
  const dry = Boolean(opts["dry-run"]),
    results = new Map()
  const summary = { cells: ids.length, tables: 0, rows: 0, bytes: 0, failures: 0, errors: [] }
  if (opts.out && !dry) {
    await mkdir(opts.out, { recursive: true, mode: 0o700 })
    if ((await readdir(opts.out)).length) fail("Archive directory must be empty.")
  }
  if (to && dry) await (await to("health")).body?.cancel()
  let next = 0
  async function one(id) {
    const meta = from ? await manifest(from, id) : index.get(id)
    if (!meta) fail("Id not found in archive index.")
    let data
    if (index) data = await archiveData(opts.in, meta)
    if (!dry && command !== "verify") {
      if (from) {
        if (meta.bytes > maxBytes) fail("Cell exceeds CLI byte limit.")
        data = await boundedExport(await from(`cells/${id}/export`), meta.bytes)
        if (data.length !== meta.bytes || inspect(data, id) !== meta.digest)
          fail("Export differs from manifest; quiesce source writers.")
      }
      if (command === "export")
        await writeFile(join(opts.out, id + ".ndjson.gz"), await compress(data), { flag: "wx", mode: 0o600 })
      else {
        const imported = await (await to(`cells/${id}/import${opts.replace ? "?replace=1" : ""}`, data)).json()
        if (imported.id !== id || imported.digest !== meta.digest) fail("Imported manifest differs from source.")
      }
    }
    if (!dry && to) {
      if (
        (await manifest(to, id)).digest !== meta.digest ||
        (command === "copy" && (await manifest(from, id)).digest !== meta.digest)
      )
        fail("Live manifest digest differs.")
    }
    results.set(id, meta)
    for (const k of ["tables", "rows", "bytes"]) summary[k] += meta[k]
  }
  async function worker() {
    while (next < ids.length) {
      const id = ids[next++]
      try {
        await one(id)
      } catch (e) {
        summary.failures++
        summary.errors.push({ id, message: safeMessage(e) })
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, ids.length) }, worker))
  if (opts.out && !dry && !summary.failures)
    await writeFile(
      join(opts.out, "index.json"),
      JSON.stringify(
        { version: 1, source: opts.from, time: new Date().toISOString(), cells: ids.map((id) => results.get(id)) },
        null,
        2,
      ) + "\n",
      { flag: "wx", mode: 0o600 },
    )
  return summary
}
