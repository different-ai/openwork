import assert from "node:assert/strict"
import { beforeEach, mock, test } from "node:test"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { Hono, type MiddlewareHandler } from "hono"
import { jsonValidator, paramValidator } from "../src/middleware/validation.js"

const organization = { id: createDenTypeId("organization"), metadata: "{}" }
const currentMember = { id: createDenTypeId("member"), userId: createDenTypeId("user") }
const team = { id: createDenTypeId("team"), name: "Editors" }
const web = { id: "sandbox_" + "a".repeat(64), label: "Web", kind: "cloud_sandbox", folder: "/shared", online: true, startsWhenNeeded: true }
const binding = { computerId: web.id, revision: "selected", label: web.label, folder: web.folder }
let teamEnabled: boolean | undefined
let teamFailure = false
let revokeOnWake = false
const workspace = mock.fn(async () => {
  if (revokeOnWake) teamEnabled = false
  return {}
})
const files = mock.fn(async () => ({ action: "list", items: [], total: 0, truncated: false }))
const pass: MiddlewareHandler = async (_c, next) => next()
const member: MiddlewareHandler = async (c, next) => {
  c.set("organizationContext", { organization, currentMember })
  await next()
}
function stub(path: string, exports: Record<string, unknown>) {
  mock.module(new URL("../src/" + path + ".ts", import.meta.url), { exports })
}
stub("middleware/index", { orgMemberRoute: () => member, jsonValidator, paramValidator })
stub("features", { requireFeature: () => pass })
stub("observability/logger", { appLogger: { warn() {} } })
stub("openwork-web-runtime-access", { getOpenWorkWebRuntimeAccess: async () => ({ hasAccess: true }), openWorkWebAccessRequiredPayload: () => ({}) })
stub("remote-sessions/cloud-actor", { resolveCloudActor: mock.fn() })
stub("remote-sessions/chat-cell", {
  hostedChatAddress: () => false,
  chatCellRequest: async (_actor: unknown, path: string) => Response.json(path === "/computers"
    ? { computers: [{ ...web, workspaceFiles: true }, { ...web, id: "managed", workspaceFiles: true }] } : binding),
})
stub("computers/cloud-chat-dispatch", { ChatComputerFailure: Error, listChatComputers: mock.fn(), managedWorkspace: mock.fn(), readDesktopFile: mock.fn() })
stub("computers/chat-sandboxes", { chatSandboxes: { workspace } })
stub("computers/managed-sandbox", { MANAGED_COMPUTER_ID: "managed", MANAGED_FILE_OPEN_LIMIT: 1024, ManagedSandboxFailure: class extends Error {}, configuredManagedSandbox: mock.fn() })
stub("computers/chat-workspace-files", {
  WorkspaceFileError: class extends Error { constructor(readonly status: number, message: string) { super(message) } },
  webComputerFiles: files,
})
stub("cache", { cache: {} })
stub("workbot-proactive/template", { readAgentTemplate: mock.fn() })
stub("member-teams", { listTeamsForMember: async (scope: unknown) => {
  assert.deepEqual(scope, { organizationId: organization.id, memberId: currentMember.id })
  if (teamFailure) throw new Error("team settings unavailable")
  return [team]
} })
stub("db", { db: {
  $primary: { select: () => ({ from: () => ({ where: () => ({ limit: async () => [organization] }) }) }) },
  select: () => ({ from: () => ({ where: async () => [{ teamId: team.id, settings: { enabled: teamEnabled } }] }) }),
} })

const { registerCloudComputerRoutes } = await import("../src/routes/remote-sessions/cloud-computers.js")
const app = new Hono()
registerCloudComputerRoutes(app)
const directory = async () => (await (await app.request("/v1/cloud/chats/computers")).json()).computers
const request = (input: object) => app.request("/v1/cloud/chats/ses_example/computer/workspace", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revision: binding.revision, ...input }),
})

beforeEach(() => {
  process.env.DEN_WORKBOT_URL = "https://workbot.example.test"
  organization.metadata = "{}"
  teamEnabled = undefined
  teamFailure = revokeOnWake = false
  workspace.mock.resetCalls()
  files.mock.resetCalls()
})

test("Workbot computer policy overrides a directory claim and blocks every workspace action before wake", async () => {
  teamEnabled = false
  assert.deepEqual(await directory(), [web, { ...web, id: "managed" }])
  for (const input of [
    { action: "list" }, { action: "read", path: "a.txt" },
    { action: "copy", messageId: "msg_plan", index: 0 },
    { action: "save", path: "a.txt", baseUpdatedAt: 1, dataBase64: "YQ==" },
  ]) assert.equal((await request(input)).status, 403)
  assert.equal(workspace.mock.callCount(), 0)
  assert.equal(files.mock.callCount(), 0)
})

test("Workbot organization and team settings govern only the existing Web computer", async () => {
  organization.metadata = JSON.stringify({ workbot: { enabled: false } })
  assert.equal((await request({ action: "list" })).status, 403)
  teamEnabled = true
  assert.deepEqual(await directory(), [{ ...web, workspaceFiles: true }, { ...web, id: "managed" }])
  assert.equal(workspace.mock.callCount(), 0)
  assert.equal((await request({ action: "list", revision: "old" })).status, 409)
  assert.equal((await request({ action: "list" })).status, 200)
  assert.equal(workspace.mock.callCount(), 1)
  assert.equal(files.mock.callCount(), 1)
})

test("missing Workbot and unreadable team settings do not grant workspace access", async () => {
  process.env.DEN_WORKBOT_URL = ""
  assert.equal((await request({ action: "list" })).status, 403)
  process.env.DEN_WORKBOT_URL = "https://workbot.example.test"
  teamFailure = true
  assert.deepEqual(await directory(), [web, { ...web, id: "managed" }])
  assert.equal((await request({ action: "list" })).status, 503)
  assert.equal(workspace.mock.callCount(), 0)
})

test("Workbot access is checked again when a sleeping computer wakes", async () => {
  revokeOnWake = true
  assert.equal((await request({ action: "list" })).status, 403)
  assert.equal(workspace.mock.callCount(), 1)
  assert.equal(files.mock.callCount(), 0)
})
