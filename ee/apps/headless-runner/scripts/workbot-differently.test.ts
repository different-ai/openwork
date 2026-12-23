import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { differentlyPolicy } from "../src/sandbox-links.js"
import { routeSessionComputers } from "../src/session-computers.js"
import { loadConfig } from "../src/config.js"
import { Store } from "../src/store.js"
import { nodeSqlite } from "../src/node-sqlite.js"

const raw = {
  HEADLESS_API_TOKEN: "a".repeat(32),
  HEADLESS_MODEL_PROTOCOL: "openai",
  HEADLESS_MODEL_BASE_URL: "https://models.test",
  HEADLESS_MODEL: "test",
  HEADLESS_DEN_API_URL: "https://den.test",
  HEADLESS_DEN_CALLBACK_TOKEN: "b".repeat(32),
  HEADLESS_GRANT_KEY: "c".repeat(32),
  HEADLESS_DIFFERENTLY_URL: "https://differently.test",
  HEADLESS_DIFFERENTLY_API_KEY: "test-key",
  HEADLESS_DIFFERENTLY_ORGANIZATION_ID: "org_example",
  HEADLESS_DIFFERENTLY_PROJECT_ID: "prj_example",
  HEADLESS_DIFFERENTLY_TEMPLATE: "workbot",
}

test("configuration requires a project, organization and template and rejects credentials in the API URL", () => {
  assert.equal(loadConfig(raw).differently?.template, "workbot")
  assert.equal(loadConfig({ ...raw, HEADLESS_DIFFERENTLY_PORT_MODE: "gateway" }).differently?.gateway, true)
  assert.throws(() => loadConfig({ ...raw, HEADLESS_DIFFERENTLY_PROJECT_ID: undefined }), /HEADLESS_DIFFERENTLY_PROJECT_ID/)
  assert.throws(() => loadConfig({ ...raw, HEADLESS_DIFFERENTLY_URL: "https://name:password@differently.test" }), /must not contain credentials/)
})

test("Den rollout is checked on each new create and the Differently key must belong to the configured project", async () => {
  const config = loadConfig(raw).differently
  assert.ok(config)
  let enabled = true
  let projectId = config.projectId
  const policy = differentlyPolicy(config, async (url, init) => {
    if (String(url).startsWith(config.denApiUrl)) {
      assert.equal(String(url), "https://den.test/v1/headless/sandbox-link/org_example?use=workbot_computer")
      assert.equal(new Headers(init?.headers).get("Authorization"), `Bearer ${config.callbackToken}`)
      return Response.json({ use: "workbot_computer", backend: "builtin", enabled, portable: false, source: "none", reason: "not_configured" })
    }
    assert.equal(String(url), "https://differently.test/v1/me")
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer test-key")
    return Response.json({ projectId, scopes: ["sandboxes:read", "sandboxes:write", "sandboxes:exec"] })
  })
  await policy.allowCreate()
  enabled = false
  await assert.rejects(policy.allowCreate(), { code: "differently_disabled" })
  await policy.verifyProject()
  projectId = "prj_other"
  await assert.rejects(policy.verifyProject(), { code: "differently_connection" })
})

function computer(image: string) {
  let opened = 0
  let deleted = 0
  const noop = () => {}
  return {
    counts: () => ({ opened, deleted }),
    prompt: "", tools: [], toolNames: new Set<string>(), image, desktopTools: [],
    has: async (id: string) => id === "hs_wb_existing",
    known: () => false, prewarm: noop, release: noop,
    delete: async () => { deleted++ },
    pauseIdle: async () => {},
    run: async () => ({ output: image }),
    pickUp: async () => null,
    previewSavedFile: async () => {},
    desktopRun: async () => ({ output: image }),
    desktopViewer: async () => {
      opened++
      return { state: "connected" as const, url: `wss://${image}.test`, expiresAt: 10, paused: false }
    },
    desktopAction: async () => ({ ok: true }),
    browserDemonstration: async () => { throw new Error("unused in this test") },
  }
}

test("the pilot binds once before use, stays isolated and reopens and deletes its original backend after flag rollback and restart", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "workbot-differently-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, "runner.sqlite")
  let store = new Store(nodeSqlite(path))
  t.after(() => store.close())
  const legacy = computer("legacy")
  const differently = computer("differently")
  let enabled = true
  let verifications = 0
  const pilot = {
    computer: differently, backend: "differently:pilot", organizationId: "org_example",
    enabled: async () => enabled, verifyProject: async () => {},
    verifyTemplate: async () => { verifications++ },
  }
  const open = (routed: ReturnType<typeof routeSessionComputers>, id: string) => routed.desktopViewer?.(id, {
    view: "computer", control: false, origin: "https://workbot.test",
  })
  for (const id of ["hs_wb_pilot", "hs_wb_existing", "hs_wb_other", "hs_wb_disabled"]) {
    store.putSession(id, { desktop: true, computer: true, owner: "wb:example", differentlyOrganizationId: id === "hs_wb_other" ? "org_other" : "org_example" })
  }
  const routed = routeSessionComputers({ store, pilot, legacy })
  const concurrent = await Promise.all([open(routed, "hs_wb_pilot"), open(routed, "hs_wb_pilot")])
  assert.deepEqual(concurrent.map(value => value?.state === "connected" && value.url), ["wss://differently.test", "wss://differently.test"])
  assert.equal(verifications, 1)
  assert.equal(store.workbotComputerBinding("hs_wb_pilot"), pilot.backend)
  assert.equal((await routed.run("hs_wb_existing", "bash", {})).output, "legacy")
  assert.equal((await routed.run("hs_wb_other", "bash", {})).output, "legacy")
  enabled = false
  store.close()
  store = new Store(nodeSqlite(path))
  const restarted = routeSessionComputers({ store, pilot, legacy })
  assert.equal((await restarted.run("hs_wb_disabled", "bash", {})).output, "legacy")
  assert.equal((await restarted.run("hs_wb_pilot", "bash", {})).output, "differently")
  await restarted.delete("hs_wb_pilot")
  assert.equal(differently.counts().deleted, 1)
  // Misconfiguration cannot hand the same conversation back to the legacy provider.
  const changed = routeSessionComputers({ store, pilot: { ...pilot, backend: "differently:other-project" }, legacy })
  await assert.rejects(changed.run("hs_wb_pilot", "bash", {}), { code: "differently_connection" })
})
