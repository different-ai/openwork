import { readFile, stat } from "node:fs/promises"
import { isIP } from "node:net"
import { dirname, join } from "node:path"
import { parseEnv } from "node:util"
import { celldNamespaceKey } from "./identity.mjs"

/** Quote a UTF-8 Text literal for the Cap'n Proto schema language. @param {string} value */
export function quote(value) {
  if (typeof value !== "string" || !value.isWellFormed()) throw new Error("expected UTF-8 text")
  return '"' + value.replace(/["\\\x00-\x1f\x7f]/g, ch => ({
    '"': '\\"', "\\": "\\\\", "\n": "\\n", "\r": "\\r", "\t": "\\t",
  })[ch] ?? `\\x${ch.charCodeAt(0).toString(16).padStart(2, "0")}`) + '"'
}

function object(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`expected object: ${label}`)
  return value
}
function fields(value, label, allowed) {
  for (const key of Object.keys(object(value, label))) {
    if (!allowed.includes(key)) throw new Error(`unsupported ${label} field: ${key}`)
  }
}
function array(value, label) {
  if (!Array.isArray(value)) throw new Error(`expected array: ${label}`)
  return value
}
function serviceName(name) {
  if (typeof name !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(name) || ["internet", "do-storage"].includes(name)) {
    throw new Error("invalid or reserved workerd service name")
  }
  return name
}
function validNetwork(value) {
  if (["public", "private", "local"].includes(value)) return true
  const match = /^([^/%]+)\/(0|[1-9][0-9]{0,2})$/.exec(value)
  if (!match) return false
  const family = isIP(match[1])
  return family !== 0 && Number(match[2]) <= (family === 4 ? 32 : 128)
}
function className(name) {
  if (typeof name !== "string" || !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) || name === "default") throw new Error("invalid Durable Object class name")
  return name
}

function wasmModules(bundle) {
  return Object.entries(object(bundle.wasm_modules ?? {}, "wasm_modules")).map(([name, file]) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || typeof file !== "string" || !/^[A-Za-z0-9_-]+\.wasm$/.test(file)) {
      throw new Error("Expected a binding name and a local WASM filename")
    }
    return [name, file]
  })
}

function worker(bundle, service, indexPath, shared) {
  const networks = new Map([
    ["openwork-artifact-storage", "artifact-network"],
    ["openwork-cloud-chats", "chat-relay"],
  ])
  if (shared && !networks.has(service)) throw new Error("unexpected shared deployment")
  fields(bundle, "wrangler.json", ["$schema", "name", "main", "compatibility_date", "compatibility_flags", "durable_objects", "migrations", "vars", "wasm_modules"])
  serviceName(bundle.name)
  if (bundle.main !== "index.js") throw new Error("bundle main must be index.js")
  if (!/^\d{4}-\d{2}-\d{2}$/.test(bundle.compatibility_date)) throw new Error("expected compatibility_date (YYYY-MM-DD)")
  const flags = array(bundle.compatibility_flags ?? [], "compatibility_flags").map(quote)
  const classes = new Map()
  for (const migration of array(bundle.migrations ?? [], "migrations")) {
    fields(migration, "migration", ["tag", "new_classes", "new_sqlite_classes"])
    for (const field of ["new_classes", "new_sqlite_classes"]) {
      for (const name of array(migration[field] ?? [], field)) {
        if (classes.has(name)) throw new Error(`duplicate migration for class ${name}`)
        classes.set(className(name), field === "new_sqlite_classes")
      }
    }
  }
  const bindings = []
  const names = new Set()
  function bind(name, binding) {
    if (typeof name !== "string" || !name || names.has(name)) throw new Error("empty or duplicate binding name")
    names.add(name)
    bindings.push(`(name = ${quote(name)}, ${binding})`)
  }
  for (const [name, value] of Object.entries(object(bundle.vars ?? {}, "vars"))) {
    if (typeof value !== "string") throw new Error(`var ${name} must be text`)
    bind(name, `text = ${quote(value)}`)
  }
  fields(bundle.durable_objects ?? {}, "durable_objects", ["bindings"])
  for (const binding of array(bundle.durable_objects?.bindings ?? [], "durable_objects.bindings")) {
    fields(binding, "Durable Object binding", ["name", "class_name"])
    if (!classes.has(binding.class_name)) throw new Error(`class ${binding.class_name} missing from migrations`)
    bind(binding.name, `durableObjectNamespace = (className = ${quote(binding.class_name)})`)
  }
  const namespaces = Array.from(classes, ([name, sql]) => `(className = ${quote(name)}, uniqueKey = ${quote(celldNamespaceKey(bundle.name, name))}, enableSql = ${sql})`)
  const bootstrap = "import { createRequire } from 'node:module'; globalThis.require = createRequire('/index.js');"
  const wasm = wasmModules(bundle)
  const entry = ["import './require.mjs';", ...wasm.map(([name, file], index) =>
    `import wasm${index} from './${file}'; Object.defineProperty(globalThis, Symbol.for('openwork.cell.wasm.${name}'), {value: wasm${index}});`),
    `export { ${["default", ...classes.keys()].join(", ")} } from './index.js';`].join(" ")
  const wasmParts = [...new Set(wasm.map(([, file]) => file))].map(file =>
    `, (name = ${quote(file)}, wasm = embed ${quote(join(dirname(indexPath), file))})`).join("")
  return `(name = ${quote(service)}, worker = (${shared ? `globalOutbound = ${quote(networks.get(service))},` : ""}
      modules = [(name = "entry.mjs", esModule = ${quote(entry)}),
                 (name = "require.mjs", esModule = ${quote(bootstrap)}),
                 (name = "index.js", esModule = embed ${quote(indexPath)})${wasmParts}],
      compatibilityDate = ${quote(bundle.compatibility_date)}, compatibilityFlags = [${flags.join(", ")}],
      bindings = [${bindings.join(",\n        ")}],
      durableObjectNamespaces = [${namespaces.join(", ")}],
      durableObjectStorage = (localDisk = "do-storage")
    ))`
}

/** Render a config without reading files. indexPath is relative to the output file. */
export function renderConfig({ kind, bundle, service = bundle?.name, outbound, indexPath = "index.js", artifacts = false, chat = false, shared = false }) {
  if (!["deployment", "node", "standalone"].includes(kind)) throw new Error("kind must be deployment, node or standalone")
  serviceName(service)
  if (shared && kind !== "deployment") throw new Error("--shared requires a deployment")
  if (chat && !artifacts) throw new Error("chat requires the artifact listener")
  if (artifacts && (kind !== "node" || service !== "openwork-headless-runner" || outbound !== undefined)) {
    throw new Error("shared listeners require the runner node without an outbound override")
  }
  const workerService = bundle && worker(bundle, service, indexPath, shared)
  if (kind !== "node" && !workerService) throw new Error("expected a parsed worker bundle")
  const services = kind === "node" ? [] : [workerService]
  const settings = []
  if (kind !== "deployment") {
    const allow = (outbound ?? (artifacts ? "public,private" : kind === "standalone" ? "public,private,local" : "public")).split(",").map(s => s.trim())
    if (!allow.every(validNetwork)) throw new Error("--outbound expects public, private, local or IPv4/IPv6 CIDR ranges")
    services.push('(name = "do-storage", disk = (writable = true))', `(name = "internet", network = (allow = [${allow.map(quote).join(", ")}],${artifacts ? ' deny = ["local"],' : ""} tlsOptions = (trustBrowserCas = true)))`)
    const sockets = [`(name = "http", http = (), service = ${quote(service)})`]
    if (artifacts) {
      sockets.push('(name = "artifacts", http = (), service = "openwork-artifact-storage")')
      services.push('(name = "artifact-network", network = (allow = ["public"], tlsOptions = (trustBrowserCas = true)))')
    }
    if (chat) {
      sockets.push('(name = "chat", http = (), service = "openwork-cloud-chats")')
      services.push('(name = "chat-relay", external = (address = "127.0.0.1:8789", http = ()))')
    }
    settings.push(`sockets = [${sockets.join(", ")}]`)
    if (kind === "node") settings.push("cluster = ()")
  } else if (outbound !== undefined) {
    throw new Error("set --outbound on the node, not the deployment")
  }
  return `using Workerd = import "/workerd/workerd.capnp";\nconst config :Workerd.Config = (\n  ${[`services = [${services.join(",\n    ")}]`, ...settings].join(",\n  ")}\n);\n`
}

/** @param {string} directory */
export async function readBundle(directory, { devVars = false } = {}) {
  const raw = await readFile(join(directory, "wrangler.json"), "utf8")
  let bundle
  try { bundle = JSON.parse(raw) } catch { throw new Error("invalid JSON in wrangler.json") }
  if (!(await stat(join(directory, "index.js"))).isFile()) throw new Error("bundle needs an index.js file")
  for (const [, file] of wasmModules(bundle)) {
    if (!(await stat(join(directory, file))).isFile()) throw new Error("bundle needs its WASM module files")
  }
  if (devVars) {
    const dotenv = await readFile(join(directory, ".dev.vars"), "utf8").catch(e => { if (e.code !== "ENOENT") throw e; return "" })
    bundle.vars = { ...object(bundle.vars ?? {}, "vars"), ...parseEnv(dotenv) }
  }
  return bundle
}
