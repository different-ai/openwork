import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { build } from "esbuild"
import { renderConfig } from "../../../packages/cell-host/src/workerd-config.mjs"

export async function writeRoomConfig(directory, key) {
  const bundle = JSON.parse(await readFile(new URL("wrangler.json", import.meta.url), "utf8"))
  await build({ absWorkingDir: import.meta.dirname, entryPoints: [bundle.main], bundle: true, platform: "node",
    format: "esm", target: "es2022", external: ["cloudflare:workers"], outfile: join(directory, "index.js") })
  bundle.main = "index.js"
  bundle.vars = { WORKSPACE_ROOM_KEY: key }
  const config = renderConfig({ kind: "standalone", bundle, outbound: "127.0.0.1/32" })
  await writeFile(join(directory, "config.capnp"), config, { mode: 0o600 })
  await mkdir(join(directory, "storage"))
}

export function roomArguments(address) {
  return ["serve", "config.capnp", "--directory-path", "do-storage=storage", "--socket-addr", "http=" + address]
}
