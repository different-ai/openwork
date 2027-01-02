import assert from "node:assert/strict"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL(".", import.meta.url))
const forbidden = /from "(node:(?!async_hooks)[^"]+|bun:[^"]+|electron|better-sqlite3|undici)"|from "(\.\.\/){2,}/

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sources(path)
    return name.endsWith(".ts") && !name.endsWith(".test.ts") ? [path] : []
  })
}

test("shared agent rules import nothing that needs a computer", () => {
  const offenders = sources(root).filter(path => forbidden.test(readFileSync(path, "utf8")))
  assert.deepEqual(offenders.map(path => path.slice(root.length)), [])
})

test("shared agent rules import their neighbours with a .js extension", () => {
  // The Desktop server compiles these files with its own settings, which accept "./x.js" and reject "./x.ts".
  const tsExtension = /from "\.{1,2}\/[^"]+\.ts"/
  const offenders = sources(root).filter(path => tsExtension.test(readFileSync(path, "utf8")))
  assert.deepEqual(offenders.map(path => path.slice(root.length)), [])
})
