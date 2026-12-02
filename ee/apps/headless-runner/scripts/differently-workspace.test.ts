import assert from "node:assert/strict"
import { test } from "node:test"
import { differentlyWorkspaces, type WorkspaceBinding } from "../src/differently-workspace.js"

const revision = "1d0d2f373ebed23811501ed5f74f38bef04742cd"
const config = {
  url: "https://differently.test", apiKey: "test-key", projectId: "prj_test", template: "workbot",
  contractCommit: revision, seed: { name: "starter", version: "v1" },
}
const ids = { openwork: { orgId: "org_test", userId: "usr_test", conversationId: "hs_wb_test" } }

test("portable workspace and sandbox metadata are omitted on an older or unpinned deployment", async () => {
  const checked: string[] = []
  const send: typeof fetch = async url => {
    checked.push(String(url))
    return Response.json({ commit: "536ebe7" })
  }
  assert.equal(await differentlyWorkspaces({ ...config, contractCommit: undefined }, send).supportsMetadata(), false)
  assert.equal(await differentlyWorkspaces(config, send).verifyPortable(), false)
  assert.deepEqual(checked, ["https://differently.test/version"])
})

test("workspace create pins the seed and caller IDs, and restart replays only the same open operation", async () => {
  let state: WorkspaceBinding = {}
  let created = 0
  let active = "sbx_azure"
  let openCalls = 0
  let key: string | null = null
  let permitted = true
  const pinned = { id: "wsp_stable", projectId: "prj_test", metadata: ids }
  const operation = () => ({
    id: "wop_stable", workspaceId: pinned.id, kind: "open", status: "succeeded",
    result: {
      sandboxId: active, pool: active === "sbx_azure" ? "azure" : "gcp", action: "restored",
      statePreserved: "files", processesPreserved: false, checkpointAt: "2026-12-01T12:00:00Z",
    },
  })
  const usage = () => Response.json({ workspaceId: pinned.id, metadata: pinned.metadata, logicalBytes: 123 })
  const send: typeof fetch = async (url, init) => {
    const { pathname } = new URL(String(url))
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer test-key")
    if (pathname === "/version") return Response.json({ commit: revision })
    if (pathname.endsWith("/workspace-seeds/starter/v1")) return Response.json({ publishedAt: "2026-12-01T11:00:00Z" })
    if (pathname.endsWith("/usage")) return usage()
    if (pathname === "/v1/workspaces" && init?.method === "POST") {
      assert.equal(++created, 1)
      assert.deepEqual(JSON.parse(String(init.body)), {
        projectId: config.projectId, template: "workbot", directory: "/workspace/project", seed: config.seed, metadata: ids,
        checkpointIntervalSeconds: 300, requirements: {
          capabilities: ["exec", "files", "ports.expose", "workspace.restore"], preferredCapabilities: ["lifecycle.pause-resume"],
        },
      })
      return Response.json(pinned, { status: 201 })
    }
    if (pathname === "/v1/workspaces") return Response.json({ items: [] })
    if (pathname === "/v1/workspaces/wsp_stable") return Response.json(pinned)
    assert.equal(pathname, "/v1/workspaces/wsp_stable/open")
    const sent = new Headers(init?.headers).get("Idempotency-Key")
    assert.ok(sent)
    assert.deepEqual(JSON.parse(String(init?.body)), { sandboxMetadata: ids })
    openCalls++
    if (openCalls === 1) {
      key = sent
      throw new DOMException("Lost open response", "TimeoutError")
    }
    if (openCalls === 2) assert.equal(sent, key)
    else assert.notEqual(sent, key)
    return Response.json(operation(), { status: 202 })
  }
  const input = { ids, read: () => state, save: (value: WorkspaceBinding) => { state = structuredClone(value) }, allowNew: async () => permitted }
  assert.equal(await differentlyWorkspaces(config, send).verifyPortable(), true)
  await assert.rejects(differentlyWorkspaces(config, send).open(input), { code: "differently_workspace_pending" })
  assert.equal(state.id, pinned.id)
  assert.equal(state.pending?.key, key)
  permitted = false
  assert.equal(await differentlyWorkspaces(config, send).open({ ...input, ids: { openwork: { conversationId: ids.openwork.conversationId } } }), "sbx_azure")
  assert.equal(await differentlyWorkspaces(config, send).open(input), null)
  permitted = true
  active = "sbx_gcp"
  assert.equal(await differentlyWorkspaces(config, send).open(input), "sbx_gcp")
  assert.equal(state.result?.sandboxId, "sbx_gcp")
  assert.deepEqual(await (await send("https://differently.test/v1/workspaces/wsp_stable/usage", { headers: { Authorization: "Bearer test-key" } })).json(),
    { workspaceId: state.id, metadata: ids, logicalBytes: 123 })
})

test("a lost create response never causes another create or a metadata-based workspace binding", async () => {
  let state: WorkspaceBinding = {}
  let created = 0
  const send: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname
    if (path === "/v1/workspaces" && init?.method === "POST") {
      created++
      throw new Error("The create response was lost")
    }
    if (path === "/v1/workspaces") return Response.json({ items: [{ id: "wsp_original", projectId: config.projectId, metadata: ids }] })
    return Response.json({ id: "wsp_original", projectId: config.projectId })
  }
  const input = { ids, read: () => state, save: (value: WorkspaceBinding) => { state = value }, allowNew: async () => created === 0 }
  await assert.rejects(differentlyWorkspaces(config, send).open(input), { code: "differently_workspace_create_unknown" })
  await assert.rejects(differentlyWorkspaces(config, send).open(input), { code: "differently_workspace_create_unknown" })
  assert.equal(state.id, undefined)
  assert.equal(created, 1)
})
