import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { dirname } from "node:path"
import test from "node:test"
import { compile } from "tailwindcss"

test("warming settings cannot replace shell typography, radii or utility rules", async () => {
  const require = createRequire(import.meta.url)
  const compiler = await compile(await readFile(new URL("./styles.css", import.meta.url), "utf8"), {
    loadStylesheet: async id => {
      const path = require.resolve(id)
      return { path, base: dirname(path), content: await readFile(path, "utf8") }
    },
  })
  const css = compiler.build(["text-sm", "rounded-lg", "bg-gray-900"])
  assert.doesNotMatch(css, /:root|:host|--text-sm:|--radius-lg:/)
  const scoped = css.match(/@scope \([^{}]+\) \{[\s\S]*?\n  \}/)?.[0]
  assert.ok(scoped)
  for (const selector of ["[data-organization-settings]", "[data-base-ui-portal]", "[data-den-portal]", ".text-sm", ".rounded-lg", ".bg-gray-900"]) {
    assert.ok(scoped.includes(selector), selector)
  }
})
