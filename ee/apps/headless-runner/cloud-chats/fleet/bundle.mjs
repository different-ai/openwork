import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { relayOrigin } from "../den-callback.mjs"

export const script = "openwork-cloud-chats"
export function fleetConfig({ OPENWORK_CHAT_ORG_ID: org, OPENWORK_CHAT_MODEL_ID: model, OPENWORK_CHAT_CELL_TOKEN: token }) {
  if (!/^org_[0-9a-z]{26}$/.test(org ?? "") || !/^gwm_[0-9a-z_]{20,180}$/.test(model ?? "") || !/^[a-f0-9]{64}$/.test(token ?? "")) {
    throw new Error("Expected a pilot organization, a gateway model and a dedicated chat service credential.")
  }
  return {
    name: script, main: "index.js", compatibility_date: "2026-09-24",
    durable_objects: { bindings: [{ name: "CHATS", class_name: "ChatCell" }] },
    migrations: [{ tag: "v1", new_sqlite_classes: ["ChatCell"] }],
    vars: {
      OPENWORK_CHAT_ORG_ID: org,
      OPENWORK_CHAT_MODEL_ID: model,
      OPENWORK_CHAT_CELL_DIGEST: createHash("sha256").update(token).digest("hex"),
      OPENWORK_CHAT_DEN_URL: relayOrigin,
    },
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [action, destination] = process.argv.slice(2)
  const out = resolve(destination)
  if (action === "build") {
    mkdirSync(out, { recursive: true, mode: 0o700 })
    execFileSync(resolve(import.meta.dirname, "../../node_modules/.bin/esbuild"), [
      resolve(import.meta.dirname, "../worker.mjs"), "--bundle", "--conditions=workerd,browser", "--main-fields=module,main",
      "--platform=node", "--format=esm", "--external:cloudflare:*", `--outfile=${resolve(out, "index.js")}`,
    ], { stdio: "inherit" })
  } else if (action === "configure") {
    writeFileSync(resolve(out, "wrangler.json"), JSON.stringify(fleetConfig(process.env)), { mode: 0o600 })
  } else throw new Error("Use build or configure and a private output directory.")
}
