// Integration proof. Attach a test caller to a real cell-host worker using a workerd service binding.
import { mkdtemp, cp, rm, writeFile, mkdir } from "node:fs/promises"
import { resolve, join } from "node:path"
import { tmpdir } from "node:os"
import { randomUUID } from "node:crypto"
import { build } from "esbuild"
import { execFileSync } from "node:child_process"
import { readBundle, renderConfig } from "../../../../../ee/packages/cell-host/src/workerd-config.mjs"
import { reviewDescriptor } from "../../contract.mjs"
import descriptor from "./dist/descriptor.json" with { type: "json" }
const repo = resolve("../../../../..")
const dir = await mkdtemp(join(tmpdir(), "blood-binding-"))
try {
  await cp("dist/bundle", join(dir, "bundle"), { recursive: true })
  const bundle = await readBundle(join(dir, "bundle"))
  const token = randomUUID()
  bundle.vars = { TOKEN: token }
  const config = renderConfig({
    kind: "standalone",
    bundle,
    indexPath: "bundle/index.js",
    outbound: "127.0.0.1/32",
  })
  const injected = config.replace(/sockets = .*/, "sockets = []").replace(
    "services = [",
    `services = [
    (name = "caller", worker = (
      compatibilityDate = "2026-09-20",
      modules = [(name = "caller.mjs", esModule = embed "caller.mjs")],
      bindings = [
        (name = "BACKEND", service = "blood-meetings"),
        (name = "DIGEST", text = "${reviewDescriptor(descriptor).digest}"),
        (name = "TOKEN", text = "${token}")
      ]
    )),`,
  )
  await writeFile(join(dir, "config.capnp"), injected, { mode: 0o600 })
  await mkdir(join(dir, "store"))
  await build({
    entryPoints: ["caller.mjs"],
    outfile: join(dir, "caller.mjs"),
    platform: "node",
    bundle: true,
    format: "esm",
  })
  execFileSync(
    process.env.WORKERD_BIN || join(repo, "ee/apps/headless-runner/node_modules/.bin/workerd"),
    ["test", "config.capnp", "-d", "do-storage=store"],
    { cwd: dir, timeout: 20000, stdio: "inherit" },
  )
} finally {
  await rm(dir, { recursive: true, force: true })
}
