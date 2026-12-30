import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { BETA, harness, type Reply } from "./harness.ts"

const MODULES = "/v1/org/modules"
const TOKEN = "synthetic-module-test-session"
const REVISION = 7
const SOURCE = 'throw new Error("Server source must not run in the CLI");\n'
const MANIFEST = {
  id: "test-module",
  name: "Test module",
  version: "1.0.0",
  permissions: [],
  reason: "Exercise local source expansion.",
  actions: [{ id: "preview", title: "Preview", kind: "run", input: "none", result: "show" }],
}

function fixture(file = "./run.js") {
  const root = mkdtempSync(join(tmpdir(), "openwork-cli-module-"))
  const dir = join(root, "module")
  mkdirSync(dir)
  writeFileSync(join(dir, "openwork.json"), JSON.stringify({ ...MANIFEST, server: { preview: { file } } }))
  writeFileSync(join(dir, "run.js"), SOURCE)
  return { root, dir }
}

function publisher(reply: Reply = { body: { revision: REVISION + 1 } }) {
  return harness({
    env: { OPENWORK_API_TOKEN: TOKEN, OPENWORK_ORG_ID: BETA.id },
    routes: ({ method, path }) => {
      if (method === "GET" && (path === MODULES || path === `${MODULES}/source`)) {
        return { body: { revision: REVISION, modules: [] } }
      }
      if (method === "PUT" && path === MODULES) return reply
      return undefined
    },
  })
}

const CHANGE = { expectedRevision: REVISION, moduleId: MANIFEST.id, manifest: { ...MANIFEST, server: { preview: SOURCE } } }

test("dev --preview confines the client proposal to a local app and never falls back to a cloud session", async () => {
  const { dir } = fixture()
  const cli = harness({ env: { OPENWORK_SERVER_URL: "https://example.org", OPENWORK_SERVER_TOKEN: TOKEN, OPENWORK_API_TOKEN: TOKEN } })
  assert.equal(await cli.run("dev", dir, "--once", "--preview"), 1)
  assert.match(cli.err.at(-1) ?? "", /client-only/)
  writeFileSync(join(dir, "openwork.json"), JSON.stringify({ ...MANIFEST, actions: [] }))
  assert.equal(await cli.run("dev", dir, "--once", "--preview"), 1)
  assert.match(cli.err.at(-1) ?? "", /loopback/)
  assert.equal(await cli.run("dev", dir, "--once", "--preview", "--sync", "--org", BETA.id), 1)
  assert.equal(await cli.run("dev", dir, "--once", "--preview", "--dry-run"), 0)
  assert.equal(cli.calls.length, 0)
})

test("dev sends a client preview to the chosen window only, keeping selectors out of sync", async () => {
  const { dir } = fixture()
  const manifest = { ...MANIFEST, actions: [] }
  writeFileSync(join(dir, "openwork.json"), JSON.stringify(manifest))
  const target = { surfaceId: "91c6ef0f-a419-4197-a91a-ff40d837b36b", epoch: "247c7dfa-89f9-45b2-84ef-547c4c266ead" }
  const options = ["--surface", target.surfaceId, "--epoch", target.epoch]
  const cli = harness({
    env: { OPENWORK_SERVER_URL: "http://127.0.0.1:8808", OPENWORK_SERVER_TOKEN: TOKEN },
    routes: () => ({ body: { ok: true, id: "modules.preview", result: { status: "awaiting_review", id: manifest.id } } }),
  })
  assert.equal(await cli.run("dev", dir, "--once", "--sync", "--org", BETA.id, ...options), 1)
  assert.equal(await cli.run("dev", dir, "--once", "--preview", "--epoch", target.epoch), 1)
  assert.equal(await cli.run("dev", dir, "--once", "--preview", ...options), 0)
  assert.equal(cli.calls.length, 1)
  assert.deepEqual(cli.sent("POST", "/experimental/ui-control/request")[0]?.body, {
    kind: "command", input: { id: "modules.preview", args: { manifest } }, target,
  })
})

test("dev --once expands and validates the local module without executing its server source", async () => {
  const cli = harness()
  assert.equal(await cli.run("dev", fixture().dir, "--once", "--json"), 0, cli.err.join("\n"))
  assert.equal(cli.calls.length, 0)
  assert.deepEqual(cli.started, [])

  assert.equal(await cli.run("dev", fixture("./missing.js").dir, "--once", "--json"), 1)
  assert.match(cli.err.at(-1) ?? "", /missing\.js/)
  assert.equal(cli.calls.length, 0)
})

test("dev --once rejects traversal and a symlink to an existing file outside the module", async () => {
  for (const kind of ["traversal", "symlink"]) {
    const { root, dir } = fixture(kind === "traversal" ? "../module-neighbor/run.js" : "./linked.js")
    const neighbor = join(root, "module-neighbor")
    mkdirSync(neighbor)
    const outside = join(neighbor, "run.js")
    writeFileSync(outside, "return 'outside the module';\n")
    if (kind === "symlink") symlinkSync(outside, join(dir, "linked.js"))

    const cli = harness()
    assert.equal(await cli.run("dev", dir, "--once", "--json"), 1, kind)
    assert.match(cli.err.at(-1) ?? "", /outside|escape|symlink|relative|within|inside|traversal/i, kind)
    assert.equal(cli.calls.length, 0, kind)
  }
})

test("publish --force uses the explicit account and org and sends expanded source at the read revision", async () => {
  const cli = publisher()
  assert.equal(await cli.run("publish", fixture().dir, "--force", "--json"), 0, cli.err.join("\n"))
  const writes = cli.calls.filter(({ method }) => method !== "GET")
  assert.deepEqual(writes.map(({ method, path, body }) => ({ method, path, body })), [{ method: "PUT", path: MODULES, body: CHANGE }])
  assert.equal(writes[0]?.headers.get("authorization"), `Bearer ${TOKEN}`)
  assert.equal(writes[0]?.headers.get("x-openwork-org-id"), BETA.id)
  assert.equal(JSON.parse(cli.out.at(-1) ?? "null").revision, REVISION + 1)
})

test("publish --dry-run does not send mutations even with --force", async () => {
  const cli = publisher()
  assert.equal(await cli.run("publish", fixture().dir, "--dry-run", "--force", "--json"), 0, cli.err.join("\n"))
  assert.equal(JSON.parse(cli.out.at(-1) ?? "null").dryRun, true)
  assert.deepEqual(cli.calls.filter(({ method }) => method !== "GET"), [])
})

test("publish --force reports a stale revision without retrying or claiming success", async () => {
  const cli = publisher({ status: 409, body: { error: "stale_revision", message: "The module revision changed. Review it before publishing again." } })
  assert.equal(await cli.run("publish", fixture().dir, "--force", "--json"), 1)
  assert.match(JSON.parse(cli.err.at(-1) ?? "null").message, /revision|changed|stale/i)
  assert.deepEqual(cli.sent("PUT", MODULES).map(({ body }) => body), [CHANGE])
  assert.deepEqual(cli.out, [])
})

test("50 — export and compare the microphone offline without touching an existing module or publishing", async () => {
  const { root } = fixture()
  const dir = join(root, "voice")
  const cli = harness()
  const fork = ["modules", "fork", "composer.button.voice", dir, "--json"]
  assert.equal(await cli.run(...fork, "--dry-run"), 0)
  assert.equal(await cli.run(...fork), 0)
  const { upstream, manifest } = JSON.parse(cli.out.at(-1) ?? "")
  assert.deepEqual(upstream.dependencies, ["dictation.toggle"])
  assert.equal(upstream.version, 1)
  assert.deepEqual(manifest.permissions, ["composer.style"])
  assert.deepEqual(Object.keys(manifest.modifications), ["composer.button.voice"])
  manifest.modifications["composer.button.voice"].when = "empty"
  writeFileSync(join(dir, "openwork.json"), JSON.stringify(manifest))
  assert.equal(await cli.run(...fork), 1)
  assert.equal(await cli.run("modules", "diff", dir, "--json"), 1)
  assert.match(cli.err.at(-1) ?? "", /composer.replace/)
  manifest.permissions.push("composer.replace")
  writeFileSync(join(dir, "openwork.json"), JSON.stringify(manifest))
  assert.equal(await cli.run("modules", "diff", dir, "--json"), 0)
  const delta = JSON.parse(cli.out.at(-1) ?? "")
  assert.equal(delta.proposed.when, "empty")
  assert.equal(delta.upstream.source.when, "always")
  writeFileSync(join(dir, "upstream.json"), JSON.stringify({ ...upstream, version: 500 }))
  assert.equal(await cli.run("modules", "diff", dir, "--json"), 1)
  assert.equal(cli.calls.length, 0)
})
