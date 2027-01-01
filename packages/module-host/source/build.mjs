import { mkdir, readFile, writeFile } from "node:fs/promises"
import { dirname, relative, resolve, join } from "node:path"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"
import { z } from "zod"
import { sha } from "./release.mjs"
import { namedRoots } from "./roots.generated.mjs"
import { boundary } from "./boundary.mjs"
import { activation, linkSDK, stub } from "./bridge.mjs"
import { checkLegacyExport, signatures } from "./signatures.mjs"
import { resourcePermissions } from "./resources.mjs"

const key = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/)
const label = z.string().trim().min(1).max(90)
const file = z.string().regex(/^(?!\/)(?!.*\\)[\w./ -]+$/).max(280)
const identity = { id: key, name: label, version: z.string().regex(/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/) }
const unique = values => new Set(values).size === values.length
export const author = z.strictObject({
  ...identity, id: key.optional(), version: identity.version.default("1.0.0"),
  client: file.optional(), server: file.optional(),
  permissions: z.array(z.string().regex(/^[a-z][a-z0-9.-]+(@[1-9]\d*)?$/)).max(64).refine(unique).default([]),
}).refine(spec => spec.client || spec.server, "Provide a client or server entry.")
  .transform(spec => ({ ...spec, id: spec.id ?? key.parse(spec.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/-$/, "")) }))
const refs = z.array(file).max(64).refine(unique)
const appConfig = z.strictObject({
  ...identity, modules: refs, defaults: z.strictObject({
    disabled: z.array(z.string()).refine(unique).optional(),
    choose: z.record(z.string(), z.string()).optional(),
  }).optional(),
})
const deployment = z.strictObject({
  organizationId: z.string().regex(/^[\w:-]{1,96}$/),
  apps: z.array(appConfig).min(1).max(24).refine(apps => unique(apps.map(app => app.id))),
  services: refs.default([]),
})
const json = async file => JSON.parse(await readFile(file, "utf8"))
const external = ["react", "react-dom", "lucide-react", "@openwork/ui/modules"]
const sharedPeers = {
  name: "shared-peers",
  setup(engine) {
    engine.onResolve({ filter: /^(react|react-dom|lucide-react|@openwork\/ui\/modules)(\/.*)?$/ }, ref => {
      if (ref.kind === "require-call") return { path: ref.path, namespace: "peer" }
      return { path: ref.path, external: true }
    })
    engine.onLoad({ filter: /.*/, namespace: "peer" }, ref => ({
      contents: "export * from " + JSON.stringify(ref.path),
      loader: "js",
    }))
  },
}
const loaders = (workletBoundary, watch) => ({
  name: "static-text",
  setup(engine) {
    engine.onResolve({ filter: /\?worklet$/ }, ref => {
      if (!workletBoundary) throw new Error("Worklets belong in the client entry.")
      return { path: resolve(ref.resolveDir, ref.path.slice(0, -8)), namespace: "worklet" }
    })
    engine.onLoad({ filter: /.*/, namespace: "worklet" }, async ref => {
      const compiled = await build({ ...opts, platform: "browser", entryPoints: [ref.path], metafile: true, minifyWhitespace: true, plugins: workletBoundary ? [workletBoundary] : [] })
      if (watch) for (const file of Object.keys(compiled.metafile.inputs)) watch.add(resolve(file))
      return { contents: compiled.outputFiles[0].text, loader: "text" }
    })
    engine.onResolve({ filter: /\?raw$/ }, ref => ({
      path: resolve(ref.resolveDir, ref.path.slice(0, -4)), namespace: "text",
    }))
    engine.onLoad({ filter: /.*/, namespace: "text" }, async ref => ({
      contents: await readFile(ref.path, "utf8"), loader: "text",
    }))
  },
})
const opts = {
  bundle: true, format: "esm", write: false, jsx: "automatic", target: "es2022",
  charset: "utf8", legalComments: "inline", keepNames: true, logLevel: "silent",
}

async function prepare({ dir, path, spec, watch }, side, blocked, functions) {
  if (!spec[side]) throw new Error("Missing " + side + " entry in " + path)
  const client = side === "client"
  const plugins = client ? [
    await boundary({ blocked, ...(functions && { entry: resolve(dir, spec.server), stub: stub(functions) }) }),
    sharedPeers,
    loaders(await boundary({ blocked }), watch),
  ] : [loaders()]
  const result = await build({
    ...opts, absWorkingDir: dir, entryPoints: [spec[side]], metafile: true, minifyWhitespace: true,
    platform: client ? "browser" : "node",
    external: client ? [...external, "@openwork/module-host/rpc", "openwork:transport", "openwork:client"] : ["@openwork/module-host/server"],
    loader: { ".html": "text", ".css": "text" }, plugins,
  })
  if (result.outputFiles.length !== 1) throw new Error("Use imports that bundle into one file.")
  const code = functions ? activation(result.outputFiles[0].text) : result.outputFiles[0].text
  const inputs = Object.keys(result.metafile.inputs).filter(file => !/^(peer|openwork-rpc):/.test(file)).map(file => /^(worklet|text):/.test(file) ? relative(dir, file.slice(file.indexOf(":") + 1)) : file).sort()
  if (watch) for (const input of inputs) watch.add(resolve(dir, input))
  const hashes = await Promise.all(inputs.map(async file => [file, sha(await readFile(resolve(dir, file)))]))
  const { id, name, version, permissions } = spec
  const info = { id, name, version, permissions, entry: spec[side], files: inputs, digest: sha(JSON.stringify([spec, hashes, code])) }
  const keys = Object.values(result.metafile.outputs)[0].exports
  const named = client && keys.some(key => namedRoots.includes(key))
  if (!client && keys.some(key => key !== "default")) {
    if (keys.includes("default")) throw new Error("Choose either named server functions or a legacy default handler object.")
    const methods = await signatures(resolve(dir, spec.server), id, watch)
    if (!methods.length || methods.length !== keys.length || methods.some(fn => !keys.includes(fn.name))) {
      throw new Error("The TypeScript server exports do not match the executable entry in " + path)
    }
    if (!permissions.every(permission => resourcePermissions.includes(permission))) {
      throw new Error("Unknown resource permission in " + path + ". Use " + resourcePermissions.join(", ") + ".")
    }
    info.functions = methods
    info.digest = sha(JSON.stringify([info.digest, methods]))
  } else if (!named && !keys.includes("default")) throw new Error("No recognized entry point in " + path)
  if (!client && keys.includes("default")) checkLegacyExport(resolve(dir, spec.server))
  if (functions) info.permissions = functions.map(fn => fn.action)
  return { code, info, named, grouped: keys.includes("default"), rpc: !!functions }
}

async function bundle(sources, code, client) {
  const result = await build({
    ...opts, absWorkingDir: fileURLToPath(new URL(".", import.meta.url)),
    stdin: { contents: code, sourcefile: "release.js" },
    platform: client ? "browser" : "node", external: client ? external : [],
    plugins: [{
      name: "reviewed-imports",
      setup(engine) {
        linkSDK(engine, client)
        engine.onResolve({ filter: /^source:/ }, ref => ({ path: ref.path, namespace: "source" }))
        engine.onLoad({ filter: /.*/, namespace: "source" }, ref => ({
          contents: sources[Number(ref.path.slice(7))].code, loader: "js",
        }))
      },
    }],
  })
  return result.outputFiles[0].text
}

export async function review(file, { watch } = {}) {
  watch?.add(resolve(file))
  const root = dirname(resolve(file))
  const config = deployment.parse(await json(file))
  const paths = [...new Set(config.apps.flatMap(app => app.modules))].sort()
  const entries = new Map()
  for (const path of new Set([...paths, ...config.services])) {
    const dir = resolve(root, path)
    const spec = author.parse(await json(join(dir, "openwork.json")))
    watch?.add(join(dir, "openwork.json"))
    entries.set(path, { dir, path, spec, watch })
  }
  const paired = paths.filter(path => entries.get(path).spec.server)
  const servers = [...new Set([...config.services, ...paired])]
  const services = await Promise.all(servers.map(path => prepare(entries.get(path), "server")))
  const blocked = services.flatMap(({ info }, index) => info.files
    .filter(file => !file.split(/[\\/]/).includes("node_modules"))
    .map(file => resolve(entries.get(servers[index]).dir, file)))
  const clients = await Promise.all(paths.map(path =>
    prepare(entries.get(path), "client", blocked, services[servers.indexOf(path)]?.info.functions)))
  const hasRPC = clients.some(source => source.rpc)
  if (![clients, services].every(list => unique(list.map(source => source.info.id)))) throw new Error("Duplicate package id.")
  // The source identity is part of the broker grant. A second client cannot
  // take over another source's generated functions via a handwritten grant.
  const owners = new Map(services.flatMap(({ info }) => (info.functions ?? []).map(fn => [fn.action, info.id])))
  for (const client of clients) {
    if (client.info.permissions.some(key => owners.has(key) && (!client.rpc || owners.get(key) !== client.info.id))) {
      throw new Error("Use a named import from this package's declared server entry. Generated functions belong to their own client.")
    }
  }
  const imports = sources => sources.map((_, i) => `import * as m${i} from "source:${i}"`).join("\n")
  const apps = config.apps.map(({ modules, ...app }) => ({ ...app, sources: modules.map(path => paths.indexOf(path)) }))
  const clientInfo = clients.map(source => source.info)
  const serverInfo = services.map(source => source.info)
  const modules = clients.map(({ grouped, named, rpc }, index) => {
    const features = grouped ? "entry.default" : "{}"
    const exports = named ? "entry" : "undefined"
    const load = rpc ? `await (await import("source:${index}")).default(call)` : `await import("source:${index}")`
    return `async (${rpc ? "call" : ""}) => {
      const entry = ${load}
      const features = ${features}
      if (!features || typeof features !== "object" || Array.isArray(features)) throw new Error("Invalid client entry.")
      return { features, exports: ${exports} }
    }`
  })
  const client = await bundle(clients, `
    const sources = ${JSON.stringify(clientInfo)}
    const apps = ${JSON.stringify(apps)}
    const entries = [${modules.join(",\n")}]
    const describe = modules => ({
      organizationId: ${JSON.stringify(config.organizationId)},
      apps: apps.map(app => ({...app, sources: app.sources.map(i => modules[i])})),
    })
    export default async function load(appId${hasRPC ? ", call" : ""}) {
      const selected = appId === undefined ? apps : apps.filter(app => app.id === appId)
      if (!selected.length) throw new Error("Unknown reviewed app.")
      const active = new Set(selected.flatMap(app => app.sources))
      const modules = await Promise.all(sources.map(async (source, index) => {
        if (!active.has(index)) return { ...source, features: {} }
        try {
          return { ...source, ...await entries[index](${hasRPC ? "call?.bind(null, source.id)" : ""}) }
        } catch {
          return { ...source, features: {}, failed: true }
        }
      }))
      return describe(modules)
    }
    load.catalog = describe(sources.map(source => ({...source, features: {}})))${hasRPC ? "\n    load.rpc = true" : ""}
  `, true)
  const factories = services.some(service => service.info.functions)
  const runtime = factories ? services.map(source => ({ ...source, code: activation(source.code) })) : services
  const handlers = services.map(({ info }, i) => factories
    ? `{ ...${JSON.stringify(info)}, load: m${i}.default, run }`
    : `{ ...${JSON.stringify(info)}, handlers: m${i}.default }`)
  const server = await bundle(runtime, `
    ${imports(runtime)}${factories ? '\n    import { run } from "openwork:scope"' : ""}
    export default [${handlers.join(",\n")}]
  `, false)
  const metadata = {
    format: 1, trust: "Trusted source. Client code runs with access to this OpenWork application. Server code runs in the operator process.", organizationId: config.organizationId, apps, clients: clientInfo, services: serverInfo,
    client: sha(client), server: sha(server),
  }
  const manifest = JSON.stringify(metadata, null, 2) + "\n"
  const clientServerModules = paired.map(path => entries.get(path).spec.id)
  return { metadata, digest: sha(manifest), manifest, client, server, clientServerModules }
}

export async function publish(result, approval, output) {
  if (result.digest !== approval) throw new Error("Approval does not match the reviewed build. Review the current sources.")
  if (!output) throw new Error("Choose an unused release directory with --out.")
  await mkdir(dirname(resolve(output)), { recursive: true })
  await mkdir(output, { mode: 0o700 })
  for (const [file, data] of [["client.mjs", result.client], ["server.mjs", result.server], ["review.json", result.manifest]]) {
    await writeFile(join(output, file), data, { flag: "wx", mode: 0o600 })
  }
}
