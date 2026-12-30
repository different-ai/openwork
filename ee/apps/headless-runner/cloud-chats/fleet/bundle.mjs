import { memberHashes } from "./admission.mjs"
import { createHash } from "node:crypto"
import { copyFileSync, mkdirSync, writeFileSync, statSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { relayOrigin } from "../den-callback.mjs"

export const script = "openwork-cloud-chats"
export function fleetConfig({ OPENWORK_CHAT_ORG_ID: org, OPENWORK_CHAT_MODEL_ID: model, OPENWORK_CHAT_CELL_TOKEN: token, OPENWORK_CHAT_MEMBER_HASHES: members }) {
  if (!/^org_[0-9a-z]{26}$/.test(org ?? "") || !/^gwm_[0-9a-z_]{20,180}$/.test(model ?? "") || !/^[a-f0-9]{64}$/.test(token ?? "")) {
    throw new Error("Expected a pilot organization, a gateway model and a dedicated chat service credential.")
  }
  return {
    name: script, main: "index.js", compatibility_date: "2026-09-24",
    wasm_modules: { OPENWORK_CHAT_SCRIPT_VM: "quickjs.wasm" },
    durable_objects: { bindings: [{ name: "CHATS", class_name: "ChatCell" }] },
    migrations: [{ tag: "v1", new_sqlite_classes: ["ChatCell"] }],
    vars: {
      OPENWORK_CHAT_ORG_ID: org,
      OPENWORK_CHAT_MEMBER_HASHES: memberHashes(members),
      OPENWORK_CHAT_CATALOG: "1",
      OPENWORK_CHAT_MODEL_ID: model,
      OPENWORK_CHAT_CELL_DIGEST: createHash("sha256").update(token).digest("hex"),
      OPENWORK_CHAT_DEN_URL: relayOrigin,
    },
  }
}

// Den supplies the sole allowed provider. Omit the SDK's embedded public models.dev data, not its decoder.
export function withoutPublicCatalog(source) {
  return source.replace(/^(\/\/ src\/models-dev\/snapshot\.txt\nvar snapshot_default = )'\{[^\n]+\}';$/m, "$1'{}';")
}

export function checkBundleSize(bytes) {
  // Leave room for the Cap'n Proto envelope within workerd's 16 MiB publication limit.
  if (bytes > 15 * 1024 * 1024) throw new Error(`Hosted chat worker is ${bytes} bytes; expected at most 15 MiB. Check the SDK catalog and bundle inputs.`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [action, destination] = process.argv.slice(2)
  const out = resolve(destination)
  if (action === "build") {
    mkdirSync(out, { recursive: true, mode: 0o700 })
    const { build } = await import("esbuild")
    const outfile = resolve(out, "index.js")
    await build({
      entryPoints: [resolve(import.meta.dirname, "../worker.mjs")], outfile, bundle: true, minify: true,
      nodePaths: process.env.NODE_PATH?.split(":").filter(Boolean),
      conditions: ["workerd", "browser"], mainFields: ["module", "main"], platform: "node", format: "esm", external: ["cloudflare:*"],
      plugins: [{
        name: "den-model-catalog",
        setup(builder) {
          builder.onLoad({ filter: /\/@opencode\/core\/dist\/chunks\/[^/]+\.js$/ }, async ({ path }) => {
            const source = await readFile(path, "utf8")
            if (source.includes("// src/models-dev/snapshot.txt")) return { contents: withoutPublicCatalog(source) }
          })
        },
      }],
    })
    const wasm = resolve(out, "quickjs.wasm")
    copyFileSync(fileURLToPath(import.meta.resolve("quickjs-wasi/quickjs.wasm")), wasm)
    const bytes = statSync(outfile).size + statSync(wasm).size
    checkBundleSize(bytes)
    console.log(`Hosted chat worker: ${bytes} bytes`)
  } else if (action === "configure") {
    writeFileSync(resolve(out, "wrangler.json"), JSON.stringify(fleetConfig(process.env)), { mode: 0o600 })
  } else throw new Error("Use build or configure and a private output directory.")
}
