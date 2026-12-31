import { fileURLToPath } from "node:url"
import { isBuiltin } from "node:module"
import { posix, resolve as resolvePath } from "node:path"
import { build } from "esbuild"
import ts from "typescript"
import { generateClient } from "../backend/generate.mjs"
import { activation } from "../source/bridge.mjs"
import { namedRoots } from "../source/roots.generated.mjs"
import { checkBackend } from "./release.mjs"
import { modelVariants } from "./variants.mjs"

const peers = ["react", "react/jsx-runtime", "react-dom", "@openwork/ui/modules"]
const extensions = [".tsx", ".ts", ".jsx", ".js"]

function staticImports(path, contents) {
  const source = ts.createSourceFile(path, contents, ts.ScriptTarget.Latest)
  function visit(node) {
    if (node.kind === ts.SyntaxKind.ImportKeyword || ts.isMetaProperty(node) ||
        ts.isIdentifier(node) && node.text === "require") {
      throw new Error("Use static ES imports in extension clients.")
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
}

function localFiles(read) {
  const files = new Map()
  let size = 0
  function resolve(importer, name) {
    const relative = posix.join(posix.dirname(importer), name)
    if (posix.isAbsolute(name) || relative.split("/").some(part =>
      !part || part.startsWith(".") || part === "node_modules" || /[:\\?#\p{Cc}\p{Cf}]/u.test(part))) {
      throw new Error("Only local source files inside this extension are supported.")
    }
    const ext = posix.extname(relative)
    const candidates = ext ? [relative] : [relative, relative + "/index"].flatMap(base => extensions.map(suffix => base + suffix))
    for (const path of candidates) {
      const extension = posix.extname(path)
      if (!extensions.includes(extension) || path.endsWith(".d.ts")) break
      if (files.has(path)) return { path, namespace: "source" }
      const contents = read(path, true)
      if (contents === undefined) continue
      size += Buffer.byteLength(contents)
      if (files.size >= 96 || size > 4 * 1024 * 1024) throw new Error("A client can use up to 96 local source files and 4 MiB.")
      staticImports(path, contents)
      files.set(path, { contents, loader: extension.slice(1) })
      return { path, namespace: "source" }
    }
    throw new Error("Expected a local .ts, .tsx, .js or .jsx file.")
  }
  return { files, resolve }
}

function bundlePlugin({ files, resolve }, manifest) {
  const backend = checkBackend(manifest)
  const { media, servicePermissions: permissions = [] } = manifest
  const shared = manifest.workspacePermissions?.includes("workspace.read")
  return { name: "openwork-client", setup(engine) {
    engine.onResolve({ filter: /.*/ }, ref => {
      if (ref.kind === "entry-point") return resolve("", ref.path)
      if (ref.kind !== "import-statement") throw new Error("Use static imports.")
      if (ref.namespace === "backend" && ref.path === "openwork:generated") return { path: ref.path, namespace: "generated" }
      if (ref.path === "openwork:permissions") {
        if (!manifest.systemPermissions) throw new Error("Declare systemPermissions and their purposes before importing openwork:permissions.")
        return { path: ref.path, namespace: "host" }
      }
      if (ref.path === "openwork:media") {
        if (!media) throw new Error("Declare media sources and their purposes in openwork.json before importing openwork:media.")
        return { path: ref.path, namespace: "host" }
      }
      if (ref.path === "openwork:channels") {
        if (!permissions.some(key => key.startsWith("channel."))) throw new Error("Request a channel watch permission.")
        return { path: ref.path, namespace: "host" }
      }
      if (ref.path.startsWith("openwork:service/")) {
        const id = ref.path.slice("openwork:service/".length)
        if (!permissions.some(key => key.split(".")[0] === "service" && key.split(".")[1] === id)) {
          throw new Error("Request a named function from this service.")
        }
        return { path: ref.path, namespace: "service" }
      }
      if (ref.path === "openwork:workspace" && !shared) throw new Error("Request workspace.read to import openwork:workspace.")
      if (peers.includes(ref.path) || ref.path === "openwork:workspace") return { path: ref.path, namespace: "host" }
      if (ref.path === "openwork:backend" && backend) return { path: ref.path, namespace: "backend" }
      if (/^\.\.?\//.test(ref.path)) return resolve(ref.importer, ref.path)
      throw new Error("Import only local client files, host peers or the declared openwork:backend.")
    })
    engine.onLoad({ filter: /.*/, namespace: "source" }, ref => files.get(ref.path))
    engine.onLoad({ filter: /.*/, namespace: "host" }, ref => ({
      contents: "module.exports = __openworkPeers[" + JSON.stringify(ref.path) + "]",
    }))
    engine.onLoad({ filter: /.*/, namespace: "service" }, ref => ({
      contents: permissions.filter(key => key.startsWith("service." + ref.path.slice("openwork:service/".length) + "."))
        .map(key => {
          const name = key.split(".")[2]
          return "export const " + name + " = __openworkPeers[" + JSON.stringify(ref.path) + "]." + name
        }).join("\n"),
    }))
    engine.onLoad({ filter: /.*/, namespace: "generated" }, () => ({
      contents: generateClient(backend.descriptor), loader: "ts",
    }))
    engine.onLoad({ filter: /.*/, namespace: "backend" }, () => ({
      contents: [
        'import { createClient as $create } from "openwork:generated"',
        "const $client = $create({ call: __openworkCall })",
        'const $tag = (fn, action) => Object.defineProperty(fn, Symbol.for("@openwork/module-host/action/1"), { value: action })',
        ...backend.descriptor.functions.map((fn, index) =>
          "export const " + fn.name + " = $tag($client." + fn.name + ", " + JSON.stringify(backend.actions[index]) + ")"),
      ].join("\n"),
    }))
  } }
}

export async function compileClient(read, manifest, entry) {
  const sources = localFiles(read)
  const bundle = await build({
    bundle: true, write: false, metafile: true, format: "esm", platform: "browser", target: "es2022",
    jsx: "automatic", keepNames: true, charset: "utf8", legalComments: "inline", logLevel: "silent",
    tsconfigRaw: {}, entryPoints: [entry], plugins: [bundlePlugin(sources, manifest)],
  })
  const [output] = Object.values(bundle.metafile.outputs)
  if (output.exports.includes("variants")) {
    const source = sources.files.get(posix.normalize(entry))
    if (output.exports.length !== 1 || !source) throw new Error("Install model variants separately from native UI.")
    return { variants: modelVariants(entry, source.contents) }
  }
  if (bundle.outputFiles.length !== 1 || output.imports.length || !output.exports.length ||
      output.exports.some(root => root !== "default" && !namedRoots.includes(root))) {
    throw new Error("Export a default feature group or named OpenWork UI roots.")
  }
  return activation(bundle.outputFiles[0].text, {
    parameter: "__openworkPeers,__openworkCall",
    result: entry => "return (({default:features={},...exports})=>({features,exports}))(" + entry + ")",
  })
}

export async function compileGuest(read, entry) {
  const { files, resolve } = localFiles(read)
  const bundle = await build({
    absWorkingDir: fileURLToPath(new URL(".", import.meta.url)),
    entryPoints: ["guest-page.mjs"], platform: "browser", target: "es2022", format: "iife",
    bundle: true, write: false, charset: "ascii", minify: true, legalComments: "inline",
    jsx: "automatic", logLevel: "silent", tsconfigRaw: {}, define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "openwork-guest", setup(engine) {
      engine.onResolve({ filter: /^openwork:guest-entry$/, namespace: "file" }, () => resolve("", entry))
      engine.onResolve({ filter: /.*/, namespace: "source" }, ref => {
        if (ref.kind === "import-statement") {
          if (/^\.\.?\//.test(ref.path)) return resolve(ref.importer, ref.path)
          if (ref.path === "react" || ref.path === "react/jsx-runtime") {
            return engine.resolve(ref.path, { kind: ref.kind, resolveDir: fileURLToPath(new URL(".", import.meta.url)) })
          }
        }
        throw new Error("Guest pages can import React, local client files and types only.")
      })
      engine.onLoad({ filter: /.*/, namespace: "source" }, ref => files.get(ref.path))
    } }],
  })
  return bundle.outputFiles[0].text
}

export async function compileLocalBackend(read, entry, sourceDir) {
  const localExtensions = [".ts", ".mts", ".js", ".mjs", ".json"]
  const files = new Map()
  let size = 0
  function resolve(importer, name) {
    const relative = posix.join(posix.dirname(importer), name)
    if (posix.isAbsolute(name) || relative.split("/").some(part =>
      !part || part.startsWith(".") || part === "node_modules" || /[:\\?#\p{Cc}\p{Cf}]/u.test(part))) {
      throw new Error("Local backends can only import node built-ins, installed npm dependencies, and local files inside this extension.")
    }
    const ext = posix.extname(relative)
    const candidates = ext ? [relative] : [relative, relative + "/index"].flatMap(base => localExtensions.map(suffix => base + suffix))
    for (const path of candidates) {
      const extension = posix.extname(path)
      if (!localExtensions.includes(extension) || path.endsWith(".d.ts")) break
      if (files.has(path)) return { path, namespace: "local-backend" }
      const contents = read(path, true)
      if (contents === undefined) continue
      size += Buffer.byteLength(contents)
      if (files.size >= 96 || size > 4 * 1024 * 1024) throw new Error("A local backend can use up to 96 local source files and 4 MiB.")
      const loader = extension === ".mts" ? "ts" : extension === ".mjs" ? "js" : extension.slice(1)
      files.set(path, { contents, loader })
      return { path, namespace: "local-backend" }
    }
    throw new Error("Expected a local .ts, .mts, .js, .mjs or .json file for the local backend.")
  }
  const bundle = await build({
    bundle: true, write: false, metafile: true, format: "esm", platform: "node", target: "node22",
    minifySyntax: true, minifyWhitespace: true, keepNames: true, charset: "utf8", legalComments: "inline",
    logLevel: "silent", tsconfigRaw: {},
    banner: { js: 'import { createRequire as __openworkCreateRequire } from "node:module"; const require = __openworkCreateRequire(import.meta.url);' },
    entryPoints: [entry],
    plugins: [{ name: "openwork-local-backend", setup(engine) {
      engine.onResolve({ filter: /.*/ }, async ref => {
        if (ref.kind === "entry-point") return resolve("", ref.path)
        if (isBuiltin(ref.path)) return { path: ref.path, external: true }
        if (ref.namespace === "local-backend") {
          if (/^\.\.?\//.test(ref.path)) return resolve(ref.importer, ref.path)
          if (sourceDir && !posix.isAbsolute(ref.path)) {
            const resolved = await engine.resolve(ref.path, {
              kind: ref.kind,
              resolveDir: resolvePath(sourceDir, posix.dirname(ref.importer)),
            })
            if (!resolved.errors.length) return resolved
          }
          throw new Error("Local backends can only import node built-ins, installed npm dependencies, and local files inside this extension.")
        }
        return undefined
      })
      engine.onLoad({ filter: /.*/, namespace: "local-backend" }, ref => files.get(ref.path))
    } }],
  })
  const [output] = Object.values(bundle.metafile.outputs)
  if (bundle.outputFiles.length !== 1 || (!output.exports.includes("default") && !output.exports.includes("createBackend"))) {
    throw new Error("Local backend entry must export default or createBackend.")
  }
  return bundle.outputFiles[0].text
}
