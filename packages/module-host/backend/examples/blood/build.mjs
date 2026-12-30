import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdir, mkdtempDisposable, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { protocol, reviewDescriptor } from "../../contract.mjs"
import { functions } from "./schema.mjs"

// Blood binds its database to a package and requires it outside the checkout.
await using cache = await mkdtempDisposable(join(tmpdir(), "meetings-compiler-"))
const blood = (...args) => execFileSync(process.env.BLOOD_BIN || "blood", args, {
  cwd: "guest", stdio: "inherit", env: { ...process.env, BLOOD_DB: join(cache.path, "db") },
})
await mkdir("dist/bundle", { recursive: true })
blood("check")
blood("test")
blood("lint")
blood(
  "build",
  "meetings.invoke",
  "--emit",
  "cdylib",
  "--target",
  "wasm32-unknown-unknown",
  "-o",
  "../dist/bundle/meetings.wasm",
)

const wasm = await readFile("dist/bundle/meetings.wasm")
if (WebAssembly.Module.imports(new WebAssembly.Module(wasm)).length) throw Error("Unexpected Wasm imports")
const {
  outputFiles: [worker],
} = await build({
  entryPoints: ["worker.mjs"],
  platform: "node",
  format: "esm",
  bundle: true,
  external: ["cloudflare:workers"],
  write: false,
})
const config = {
  name: "blood-meetings",
  main: "index.js",
  compatibility_date: "2026-09-20",
  compatibility_flags: [],
  wasm_modules: { MEETINGS: "meetings.wasm" },
  durable_objects: { bindings: [{ name: "BOOKS", class_name: "Book" }] },
  migrations: [{ tag: "v1", new_sqlite_classes: ["Book"] }],
}
const revision = createHash("sha256")
  .update(wasm)
  .update(worker.contents)
  .update(JSON.stringify({ config, protocol, functions }))
  .digest("hex")
  .slice(0, 20)
const { descriptor } = reviewDescriptor({ protocol, id: "meetings", revision, functions })
await writeFile("dist/descriptor.json", JSON.stringify(descriptor, null, 2) + "\n")
await writeFile("dist/bundle/index.js", "const descriptor = " + JSON.stringify(descriptor) + ";\n" + worker.text)
await writeFile("dist/bundle/wrangler.json", JSON.stringify(config, null, 2) + "\n")
console.log("Blood backend", revision, wasm.length, "bytes,", functions.length, "operations")
