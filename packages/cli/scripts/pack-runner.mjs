// Run on the target OS / architecture. The installer extracts this archive as
// the app directory, so a headless host doesn't need npm or a native toolchain.
// The archive includes all of src, including the terminal host's sibling modules.
import { writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { buildCliTarGz } from "./pack-cli.ts"

const root = fileURLToPath(new URL("../", import.meta.url))
const platform = `${process.platform}-${process.arch}`
const destination = resolve(process.argv[2] ?? `openwork-runner-${platform}.tar.gz`)
const binding = `@lydell/node-pty-${platform}`
const wrapper = createRequire(import.meta.url).resolve("node-pty")
const native = createRequire(wrapper).resolve(binding)
writeFileSync(destination, buildCliTarGz(root, [
  { name: "node-pty", root: dirname(wrapper) },
  { name: binding, root: dirname(dirname(native)) },
]))
console.log(destination)
