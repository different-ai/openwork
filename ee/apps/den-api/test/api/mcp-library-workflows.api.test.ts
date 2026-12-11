/**
 * The Library lists accessible saved workflows and reads retained results
 * without running workflows or expanding who can see their results.
 */
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { and, count, isNotNull } from "@openwork-ee/den-db/drizzle"
import {
  AuditOperationTable,
  AuditUsageFactTable,
  AutomationRunTable,
  CapabilityToolOutcomeDailyTable,
  CapabilityUsageEventTable,
  WorkflowRunTable,
} from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, list, text, type Session } from "./harness.js"
import { initialize, libraryClient, libraryFlag, libraryResource } from "./mcp-library-helpers.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud" } })
let rowsBefore: Awaited<ReturnType<typeof countRows>> | undefined
after(async () => {
  try {
    if (rowsBefore) assert.deepEqual(await countRows(), rowsBefore, "Library requests do not create receipts, snapshots, runs, audit operations or usage")
  } finally {
    await den.close()
  }
})
const { db } = await import("../../src/db.js")
const { DEN_MCP_GRANT_ID_CLAIM, DEN_MCP_ORG_ID_CLAIM, DEN_MCP_RESOURCE_CLAIM, DEN_MCP_TOKEN_USE_CLAIM } = await import("../../src/auth.js")
const { rpc, result, authorize } = libraryClient(den, {
  grant: DEN_MCP_GRANT_ID_CLAIM, org: DEN_MCP_ORG_ID_CLAIM, resource: DEN_MCP_RESOURCE_CLAIM, tokenUse: DEN_MCP_TOKEN_USE_CLAIM,
})

async function countRows() {
  const run = WorkflowRunTable
  const database = db.$primary
  const counts = await Promise.all([
    database.select({ receipts: count() }).from(run),
    database.select({ versionedSnapshots: count() }).from(run).where(isNotNull(run.config_object_version_id)),
    database.select({ retainedSnapshots: count() }).from(run).where(and(isNotNull(run.config_object_version_id), isNotNull(run.result_markdown))),
    database.select({ automationRuns: count() }).from(AutomationRunTable),
    database.select({ auditOperations: count() }).from(AuditOperationTable),
    database.select({ auditUsage: count() }).from(AuditUsageFactTable),
    database.select({ capabilityUsage: count() }).from(CapabilityUsageEventTable),
    database.select({ toolUsage: count() }).from(CapabilityToolOutcomeDailyTable),
  ])
  return Object.assign({}, ...counts.flat())
}

async function saveAndRun(owner: Session, orgId: string, options: { title: string; description: string; code: string; pluginId?: string; mode?: "live" }) {
  const api = den.as(owner, orgId)
  const token = await den.mintMcpToken(owner, orgId)
  const draft = await den.callMcpTool(token, "execute_capability_script", { code: options.code })
  assert.equal(draft.status, 200, "authoring call status")
  assert.equal(draft.rpcError, null)
  assert.equal(draft.isError, false, "the workflow passed its authoring test")
  const authoringReceiptId = text(field(draft.structured, "metadata", "receiptId"), "authoring receipt")
  const saved = await api("POST", "/v1/workflows", {
    name: options.title, description: options.description, ...(options.pluginId ? { pluginId: options.pluginId } : {}), receiptId: authoringReceiptId,
  })
  assert.equal(saved.status, 201, "save the tested workflow")
  const name = normalizeDenTypeId("configObject", text(field(saved.body, "configObjectId"), "workflow identifier"))
  const pluginId = normalizeDenTypeId("plugin", text(field(saved.body, "pluginId"), "plugin identifier"))
  const configObjectVersionId = normalizeDenTypeId("configObjectVersion", text(field(saved.body, "configObjectVersionId"), "workflow version"))
  const run = await api("POST", `/v1/workflows/${name}/run`, { pluginId, configObjectVersionId, mode: options.mode ?? "adhoc" })
  assert.equal(run.status, 200, "run the saved workflow version")
  const receiptId = text(field(run.body, "receiptId"), "saved run receipt")
  assert.notEqual(receiptId, authoringReceiptId)
  const snapshot = await api("GET", `/v1/workflows/${name}/snapshots/${receiptId}`)
  assert.equal(snapshot.status, 200, "the saved run produced a retained snapshot")
  return {
    name, title: options.title, description: options.description, pluginId, configObjectVersionId, receiptId,
    producedAt: text(field(snapshot.body, "finishedAt"), "snapshot completion time"),
    markdown: text(field(snapshot.body, "markdown"), "snapshot text"),
    data: field(snapshot.body, "value"),
  }
}

async function connect(member: Session, orgId: string) {
  const token = await authorize(member, orgId, libraryResource, "library:read")
  const response = await rpc(token, "initialize", initialize)
  const headers: Record<string, string> = { "mcp-protocol-version": text(field(result(response), "protocolVersion"), "protocol version") }
  const session = response.headers.get("mcp-session-id")
  if (session) headers["mcp-session-id"] = session
  assert.equal((await rpc(token, "notifications/initialized", {}, headers)).status, 202)
  return async (method: string, params = {}) => result(await rpc(token, method, params, headers))
}

let readerClient: Awaited<ReturnType<typeof connect>>
let ownerClient: Awaited<ReturnType<typeof connect>>
let shared: Awaited<ReturnType<typeof saveAndRun>>
let privateResult: Awaited<ReturnType<typeof saveAndRun>>
let hidden: Awaited<ReturnType<typeof saveAndRun>>
let foreign: Awaited<ReturnType<typeof saveAndRun>>

before(async () => {
  assert.equal((await den.asPlatformAdmin("PUT", libraryFlag, { enabled: true })).status, 200)
  const first = await den.createOrg(await den.signUp("Workspace owner"), "First workspace")
  const reader = await den.newMember(first.owner, first.orgId, "Library reader")
  const other = await den.createOrg(await den.signUp("Other owner"), "Other workspace")
  const api = den.as(first.owner, first.orgId)
  const plugin = await api("POST", "/v1/plugins", { name: "Shared reports" })
  assert.equal(plugin.status, 201)
  const pluginId = text(field(plugin.body, "item", "id"), "shared plugin identifier")
  assert.equal((await api("POST", `/v1/plugins/${pluginId}/access`, { orgMembershipId: reader.memberId, role: "viewer" })).status, 201)
  shared = await saveAndRun(first.owner, first.orgId, {
    title: "Weekly digest", description: "Summarizes inventory.", code: 'return { marker: "Shared saved result", total: 3 }', pluginId,
  })
  privateResult = await saveAndRun(first.owner, first.orgId, {
    title: "Daily summary", description: "Summarizes the live view.", code: 'return { marker: "Private live result", detail: "<".repeat(51_000) }', pluginId, mode: "live",
  })
  hidden = await saveAndRun(first.owner, first.orgId, {
    title: "Hidden report", description: "Private workflow.", code: 'return "Hidden workflow result"',
  })
  foreign = await saveAndRun(other.owner, other.orgId, {
    title: "Foreign report", description: "Other workspace workflow.", code: 'return "Other workspace result"',
  })
  const readerSnapshot = (workflow: typeof shared) => den.as(reader, first.orgId)("GET", `/v1/workflows/${workflow.name}/snapshots/${workflow.receiptId}`)
  assert.equal((await readerSnapshot(shared)).status, 200, "ordinary saved plugin results are shared with workflow viewers")
  assert.equal((await readerSnapshot(privateResult)).status, 404, "a live result is visible only to the member who ran it")

  const later = new Date(Date.parse(shared.producedAt) + 1_000)
  await db.$primary.insert(WorkflowRunTable).values(Array.from({ length: 101 }, () => ({
    id: createDenTypeId("workflowRun"),
    organization_id: normalizeDenTypeId("organization", first.orgId),
    org_membership_id: normalizeDenTypeId("member", first.owner.memberId),
    plugin_id: shared.pluginId,
    config_object_id: shared.name,
    config_object_version_id: shared.configObjectVersionId,
    source: `plugin:${shared.pluginId}:${shared.name}`,
    code_digest: "fixture-failure",
    status: "failed" as const,
    started_at: later,
    finished_at: later,
  })))
  rowsBefore = await countRows()
  readerClient = await connect(reader, first.orgId)
  ownerClient = await connect(first.owner, first.orgId)
})

async function call(client: typeof readerClient, name: string, args = {}) {
  return await client("tools/call", { name, arguments: args })
}

function structured(response: unknown) {
  assert.notEqual(field(response, "isError"), true, JSON.stringify(field(response, "content")))
  return field(response, "structuredContent")
}

function expectError(response: unknown, message: string) {
  assert.equal(field(response, "isError"), true)
  assert.equal(field(response, "structuredContent"), undefined)
  assert.deepEqual(field(response, "content"), [{ type: "text", text: message }])
}

test("the workflow tools publish titles and strict read-only schemas", async () => {
  const tools = list(field(await readerClient("tools/list"), "tools"))
  for (const [name, title, properties] of [
    ["list_workflows", "List workflows", ["limit", "query"]],
    ["get_workflow_result", "Read workflow result", ["name"]],
  ] as const) {
    const tool = tools.find((entry) => entry.name === name)
    assert.ok(tool)
    assert.equal(tool.title, title)
    assert.match(text(tool.description, "tool description"), /does not run/i)
    assert.deepEqual(tool.annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false })
    assert.equal(field(tool.inputSchema, "type"), "object")
    assert.equal(field(tool.inputSchema, "additionalProperties"), false)
    assert.deepEqual(Object.keys(field(tool.inputSchema, "properties") ?? {}).sort(), properties)
    assert.equal(field(tool.outputSchema, "type"), "object")
    assert.equal(field(tool.outputSchema, "additionalProperties"), false)
  }
  assert.equal(field(await call(readerClient, "list_workflows", { limit: 101 }), "isError"), true)
  assert.equal(field(await call(readerClient, "get_workflow_result", { name: shared.name, refresh: true }), "isError"), true)
})

test("the list shows only accessible workflows and only readable result times", async () => {
  const { name, title, description, producedAt } = shared
  const weekly = { name, title, description, lastRunAt: producedAt }
  const daily = { name: privateResult.name, title: privateResult.title, description: privateResult.description }
  const readList = async (args = {}) => structured(await call(readerClient, "list_workflows", args))
  assert.deepEqual(await readList(), { workflows: [daily, weekly], total: 2, truncated: false })
  assert.deepEqual(await readList({ limit: 1 }), { workflows: [daily], total: 2, truncated: true })
  for (const query of ["DIGEST", "INVENTORY", name.toUpperCase()]) {
    assert.deepEqual(await readList({ query }), { workflows: [weekly], total: 1, truncated: false })
  }
  assert.deepEqual(await readList({ query: "report" }), { workflows: [], total: 0, truncated: false })
})

test("repeated reads return the same saved result even after more than 100 newer failures", async () => {
  const get = () => call(readerClient, "get_workflow_result", { name: shared.name })
  const first = await get()
  assert.deepEqual(structured(first), {
    name: shared.name, producedAt: shared.producedAt, text: shared.markdown, data: shared.data, truncated: false,
  })
  assert.deepEqual(structured(await get()), structured(first))
  assert.equal(field(list(field(first, "content"))[0], "text"), `Saved result produced at ${shared.producedAt}\n\n${shared.markdown}`)
})

test("only the runner can read a saved live result, and oversized text is cut", async () => {
  const args = { name: privateResult.name }
  expectError(await call(readerClient, "get_workflow_result", args), "No saved result is available for this workflow.")
  const response = await call(ownerClient, "get_workflow_result", args)
  const saved = structured(response)
  assert.equal(field(saved, "producedAt"), privateResult.producedAt)
  assert.equal(field(saved, "truncated"), true)
  assert.ok(privateResult.markdown.length > 200_000)
  assert.equal(field(saved, "text"), privateResult.markdown.slice(0, 200_000))
  assert.deepEqual(field(saved, "data"), privateResult.data)
  assert.match(text(field(list(field(response, "content"))[0], "text"), "result fallback"), /\[Saved result truncated\.\]$/)
})

test("hidden, missing and other-workspace workflows are indistinguishable", async () => {
  for (const name of [hidden.name, createDenTypeId("configObject"), foreign.name]) {
    expectError(await call(readerClient, "get_workflow_result", { name }), "This workflow is not available to you.")
  }
})
