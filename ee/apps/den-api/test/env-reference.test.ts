import assert from "node:assert/strict"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { test } from "node:test"
import ts from "typescript"
import { metadata, referencePath, renderReference, validateInventory } from "../scripts/env-reference.js"
import { DEN_API_ENV_GROUPS, EnvSchema } from "../src/env-schema.js"
import { ENV_PARITY_SNAPSHOTS } from "./fixtures/env-parity/snapshots.js"

const root = new URL("../", import.meta.url)
const inventory = validateInventory(metadata)

test("the reference covers the schema exactly and the generated file is current", () => {
  assert.deepEqual(Object.values(DEN_API_ENV_GROUPS).flat().sort(), Object.keys(EnvSchema.shape).sort())
  assert.ok(readFileSync(referencePath, "utf8") === renderReference(inventory),
    "Stale env-reference.md: run pnpm --filter @openwork-ee/den-api env:reference:write and review the diff")
})

test("missing, extra, duplicated and misclassified settings are rejected", () => {
  const copy = structuredClone(inventory)
  const core = Object.values(copy.schema.core)[0]
  const first = core.shift()
  assert.ok(first)
  assert.throws(() => validateInventory(copy), /Undocumented schema input/)
  core.push({ ...first, name: "DEN_UNKNOWN_INPUT" })
  assert.throws(() => validateInventory(copy), /Wrong group for DEN_UNKNOWN_INPUT/)
  core.pop()
  core.push(first, first)
  assert.throws(() => validateInventory(copy), /Duplicate setting/)
  core.pop()
  for (const field of ["owner", "category", "purpose", "omitted"]) {
    const row = { ...first }
    core[core.length - 1] = row
    for (const value of [undefined, "  "]) {
      Object.assign(row, { [field]: value })
      assert.throws(() => validateInventory(copy), new RegExp(field))
    }
  }
  for (const field of ["owner", "category"]) {
    core[core.length - 1] = { ...first, [field]: "unknown" }
    assert.throws(() => validateInventory(copy), new RegExp(field))
  }
})

test("documented defaults agree with scalar defaults supplied by the schema", () => {
  const rows = Object.values(inventory.schema).flatMap(topics => Object.values(topics).flat())
  for (const [name, field] of Object.entries(EnvSchema.shape)) {
    const result = field.safeParse(undefined)
    if (!result.success || result.data === undefined || typeof result.data === "object") continue
    const value = String(result.data)
    const expected = value === "true" ? "On" : value === "false" ? "Off" : value
    const omitted = rows.find(row => row.name === name)?.omitted
    assert.ok(omitted === expected || omitted?.startsWith(`${expected} `) || omitted?.startsWith(`${expected};`),
      `Start the omitted behavior for ${name} with its default: ${expected}`)
  }
})

test("the five-input MySQL example needs no hosted settings; explicit PlanetScale still requires its credentials", () => {
  const minimal = ENV_PARITY_SNAPSHOTS["minimal-self-hosted"]
  assert.deepEqual(Object.keys(minimal).sort(), ["BETTER_AUTH_SECRET", "DATABASE_URL", "DEN_BASE_URL", "DEN_BOOTSTRAP_ADMIN_EMAILS", "DEN_DB_ENCRYPTION_KEY"])
  assert.ok(EnvSchema.safeParse(minimal).success)
  const explicit = EnvSchema.safeParse({ ...minimal, DB_MODE: "planetscale" })
  assert.ok(!explicit.success)
  assert.deepEqual(explicit.error.issues.map(issue => issue.path[0]).sort(), ["DATABASE_HOST", "DATABASE_PASSWORD", "DATABASE_USERNAME"])
})

// Inspect syntax, not comments, string examples or the environment of the test runner.
function literalReads(filename: string, source: string) {
  const file = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest)
  const names = new Set<string>()
  function visit(node: ts.Node) {
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const receiver = node.expression.getText(file)
      const key = ts.isPropertyAccessExpression(node) ? node.name.text
        : ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : undefined
      if (key && /^[A-Z][A-Z0-9_]+$/.test(key) && ["process.env", "env", "environment", "source"].includes(receiver)) names.add(key)
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return names
}

test("literal environment reads and active example settings have an owner", () => {
  const documented = new Set([...Object.keys(EnvSchema.shape), ...Object.values(inventory.otherReaders).flat().map(row => row.name)])
  const readers = new Set(Object.keys(inventory.otherReaders))
  for (const file of readdirSync(new URL("src/", root), { recursive: true, encoding: "utf8" })) {
    if (/\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file)) readers.add(`src/${file.replaceAll("\\", "/")}`)
  }
  for (const path of readers) {
    const url = new URL(path, root)
    assert.ok(existsSync(url), `Missing environment reader: ${path}`)
    const source = readFileSync(url, "utf8")
    if (!source.includes("process.env") && !Object.hasOwn(inventory.otherReaders, path)) continue
    for (const name of literalReads(path, source)) assert.ok(documented.has(name), `Undocumented ${name} in ${path}`)
  }
  const example = readFileSync(new URL(".env.example", root), "utf8")
  for (const [, name] of example.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)) assert.ok(documented.has(name), `Undocumented ${name} in .env.example`)
})
