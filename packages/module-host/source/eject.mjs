import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { sha } from "./release.mjs"

const target = "composer.button.voice"
const child = "Microphone.tsx"
async function upstream() {
  const file = new URL("../../ui/src/react/modules/microphone.tsx", import.meta.url)
  return (await readFile(file, "utf8")).replace('from "./contract"', 'from "@openwork/ui/modules"')
}
export async function eject(id, folder, name = "my-mic") {
  if (id !== target || !folder || !/^[a-z][a-z0-9-]{0,63}$/.test(name)) throw new Error("Use eject composer.button.voice <new-folder> [--id my-mic].")
  const source = await upstream()
  const files = {
    "openwork.json": JSON.stringify({ id: name, name: "My microphone", version: "1.0.0", client: "client.ts", permissions: [] }, null, 2) + "\n",
    "client.ts": 'import type { ClientFeatures } from "@openwork/ui/modules"\nimport { Microphone } from "./Microphone"\n\nexport default { voice: { microphone: { render: Microphone } } } satisfies ClientFeatures\n',
    [child]: source,
    "upstream.json": JSON.stringify({ target, file: child, digest: sha(source), source }, null, 2) + "\n",
  }
  await mkdir(folder)
  for (const [path, data] of Object.entries(files)) await writeFile(join(folder, path), data, { flag: "wx" })
  return { target, files: Object.keys(files) }
}
export async function changes(folder) {
  const base = JSON.parse(await readFile(join(folder, "upstream.json"), "utf8"))
  if (base.target !== target || base.file !== child || sha(base.source) !== base.digest) throw new Error("The source baseline changed.")
  const current = await readFile(join(folder, child), "utf8")
  const latest = await upstream()
  function diff(text) {
    const before = base.source.split("\n"), after = text.split("\n")
    let start = 0
    while (start < before.length && before[start] === after[start]) start++
    let end = 0
    while (end + start < Math.min(before.length, after.length) && before.at(-1-end) === after.at(-1-end)) end++
    return text === base.source ? null : {
      line: start + 1, removed: before.slice(start, before.length-end), added: after.slice(start, after.length-end),
    }
  }
  return { target, file: child, base: base.digest, local: diff(current), upstream: diff(latest) }
}
