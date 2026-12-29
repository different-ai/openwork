import { realpath, stat } from "node:fs/promises"
import { isAbsolute } from "node:path"
import { fileURLToPath } from "node:url"

const sdk = ["../server.mjs", "./scope.mjs", "./server.mjs"].map(file => fileURLToPath(new URL(file, import.meta.url)))
const deny = text => ({ errors: [{ text }] })
const serverOnly = () => deny("Server-only source cannot be bundled into a client. Import a named function from this module's approved server entry.")

// Include hard links and case aliases on case-insensitive filesystems.
async function identity(file) {
  const { dev, ino } = await stat(file, { bigint: true })
  return `${dev}:${ino}`
}

export async function boundary({ entry, stub, blocked = [] }) {
  if ((entry != null || stub != null) && (!entry || !isAbsolute(entry) || typeof stub !== "string")) {
    throw new Error("Provide an absolute server entry and its generated RPC stub together.")
  }
  const approved = entry && await realpath(entry)
  const paths = new Set([...sdk, ...blocked])
  if (approved) paths.add(approved)
  const privateFiles = new Set(await Promise.all([...paths].map(identity)))
  for (const path of await Promise.all([...paths].map(file => realpath(file)))) paths.add(path)
  return {
    name: "openwork-server-boundary",
    setup(engine) {
      engine.onResolve({ filter: /^@openwork\/module-host\/(source\/)?server([./?#]|$)/ }, serverOnly)

      // Check the actual file before any loader can read it, including ?raw,
      // ?worklet, and files esbuild discovered by expanding an import glob.
      engine.onLoad({ filter: /.*/ }, async ref => {
        if (!isAbsolute(ref.path)) return
        if (paths.has(ref.path) || paths.has(await realpath(ref.path)) || privateFiles.has(await identity(ref.path))) {
          return serverOnly()
        }
      })

      if (!approved) return
      const resolving = {}
      engine.onResolve({ filter: /.*/ }, async ({ path, ...ref }) => {
        if (ref.pluginData === resolving || ref.namespace === "openwork-rpc") return

        // Ask esbuild so that tsconfig paths, package exports and .js -> .ts
        // substitution resolve exactly as they do for ordinary client imports.
        const target = await engine.resolve(path, { ...ref, pluginData: resolving })
        if (target.namespace !== "file" || target.external || !isAbsolute(target.path)) return
        if (await realpath(target.path) !== approved) return
        if (!["import-statement", "dynamic-import"].includes(ref.kind) || target.suffix || Object.keys(ref.with).length) {
          return deny("Use a plain ES module import for the approved server entry. Loaders, attributes and require are unsupported.")
        }
        return { path: "server", namespace: "openwork-rpc" }
      })
      engine.onLoad({ filter: /.*/, namespace: "openwork-rpc" }, () => ({ contents: stub, loader: "js" }))
    },
  }
}
