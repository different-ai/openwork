import assert from "node:assert/strict"
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs"
import { basename, extname, join, resolve, sep } from "node:path"
import test from "node:test"
import ts from "typescript"
import { PLUGIN_PARITY } from "./plugin-parity.ts"

const repo = resolve(import.meta.dirname, "../../..")
const desktop = "apps/server/src/opencode-plugins"
const cloudRoots = ["ee/apps/headless-runner/cloud-chats", "ee/apps/den-api/src/remote-sessions"].map(path => join(repo, path))

function pluginFiles(directory: string): string[] {
  return readdirSync(join(repo, directory), { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return pluginFiles(path)
    return entry.isFile() && !/\.(?:test|spec)(?:\.[^.]+)?$/.test(entry.name) ? [path] : []
  })
}

const plugins = new Map<string, string>()
for (const path of pluginFiles(desktop).sort()) {
  const key = basename(path, extname(path))
  assert.ok(!plugins.has(key), `${path} shares a parity key with ${plugins.get(key)}`)
  plugins.set(key, path)
}

function isCloudFile(path: string): boolean {
  const target = resolve(repo, path)
  const root = cloudRoots.find(candidate => target.startsWith(candidate + sep))
  return root !== undefined && statSync(target, { throwIfNoEntry: false })?.isFile() === true &&
    realpathSync(target).startsWith(realpathSync(root) + sep)
}

function referencesSharedRules(path: string): boolean {
  const source = ts.createSourceFile(path, readFileSync(join(repo, path), "utf8"), ts.ScriptTarget.Latest)
  return source.statements.some(statement => {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) return false
    const specifier = statement.moduleSpecifier
    return specifier !== undefined && ts.isStringLiteral(specifier) &&
      (specifier.text === "@openwork/agent-rules" || specifier.text.startsWith("@openwork/agent-rules/"))
  })
}

test("every Desktop plugin has a parity entry and no entries are stale", () => {
  const missing = [...plugins].filter(([name]) => !Object.hasOwn(PLUGIN_PARITY, name)).map(([, path]) => path)
  const stale = Object.keys(PLUGIN_PARITY).filter(name => !plugins.has(name))
  assert.deepEqual(missing.map(path => `Unclassified plugin: ${path}`).concat(
    stale.map(name => `Stale parity entry: ${name} (no file in ${desktop})`),
  ), [])
})

test("every plugin parity entry has a reason and its claimed implementation exists", () => {
  for (const [name, entry] of Object.entries(PLUGIN_PARITY)) {
    const path = plugins.get(name)
    const label = path ?? name
    assert.ok(entry.reason.trim(), `${label} needs a nonempty reason`)
    if (entry.cloud === "equivalent") {
      assert.ok(entry.equivalent?.length, `${label} needs a Cloud equivalent file`)
      for (const replacement of entry.equivalent) {
        assert.ok(isCloudFile(replacement), `${label} refers to missing or out-of-scope Cloud file: ${replacement}`)
      }
    } else {
      assert.equal(entry.equivalent, undefined, `${label} is not equivalent and must not list Cloud equivalents`)
    }
    if (entry.cloud === "gap" || entry.planned !== undefined) {
      assert.ok(entry.planned?.trim(), `${label} needs a nonempty planned sentence`)
    }
    if (entry.cloud === "shared" || entry.cloud === "shared-logic") {
      assert.ok(path, `${label} has no Desktop file`)
      assert.ok(referencesSharedRules(path), `${path} must import or re-export from @openwork/agent-rules`)
    }
  }
})
