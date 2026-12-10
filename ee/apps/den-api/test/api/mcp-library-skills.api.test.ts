import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { count } from "@openwork-ee/den-db/drizzle"
import { AuditOperationTable, CapabilityUsageEventTable } from "@openwork-ee/den-db/schema"
import { bootDen, field, list, summary, text, type Session } from "./harness.js"
import { libraryClient, libraryFlag, libraryResource, libraryScope } from "./mcp-library-helpers.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud" } })
after(() => den.close())
const { db } = await import("../../src/db.js")
const { DEN_MCP_GRANT_ID_CLAIM, DEN_MCP_ORG_ID_CLAIM, DEN_MCP_RESOURCE_CLAIM, DEN_MCP_TOKEN_USE_CLAIM } = await import("../../src/auth.js")
const { rpc, result, authorize } = libraryClient(den, { grant: DEN_MCP_GRANT_ID_CLAIM, org: DEN_MCP_ORG_ID_CLAIM, resource: DEN_MCP_RESOURCE_CLAIM, tokenUse: DEN_MCP_TOKEN_USE_CLAIM })

const guideTitle = "reference-guide"
const largeTitle = "large-reference"
const privateTitle = "private-reference"
const foreignTitle = "other-workspace-reference"
const guideDescription = "An approved reference for reading."
const guidePath = "references/guide.md"
const guideText = "# Reference guide\n\nA supporting text file.\n"
const binaryPath = "assets/template.png"
const binary = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0])
const largePath = "references/large.txt"
const maxTextLength = 200_000
const largeBody = "a".repeat(maxTextLength + 100)
const largeFile = `${"b".repeat(maxTextLength - 1)}\u{1f680}tail`
const guideMarkdown = markdown(guideTitle, guideDescription, "# Reference guide")
const largeMarkdown = markdown(largeTitle, "A long reference with a supporting file.", largeBody)
const missingName = "no-such-reference-00000000"
let token: string
let guideName: string
let largeName: string
let privateName: string
let foreignName: string
let usageBefore: Awaited<ReturnType<typeof usageRows>>

function markdown(name: string, description: string, body: string) {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}`
}

async function publish(
  owner: Session,
  orgId: string,
  input: { name: string; rawSourceText: string; files: ({ path: string } & ({ text: string } | { base64: string }))[]; readerId?: string; needsSetup?: boolean },
) {
  const created = await den.as(owner, orgId)("POST", "/v1/plugins", {
    name: `${input.name} plugin`,
    components: [
      { type: "skill", input: { rawSourceText: input.rawSourceText, normalizedPayloadJson: { files: input.files } } },
      ...(input.needsSetup ? [{ type: "mcp", input: { normalizedPayloadJson: {
        mcpServers: { reference: { url: "https://mcp.example.invalid/tools" } },
      } } }] : []),
    ],
  })
  assert.equal(created.status, 201, summary(created))
  const pluginId = text(field(created.body, "item", "id"), "plugin ID")
  if (input.readerId) {
    const granted = await den.as(owner, orgId)("POST", `/v1/plugins/${pluginId}/access`, { orgMembershipId: input.readerId, role: "viewer" })
    assert.equal(granted.status, 201, summary(granted))
  }
}

async function catalogName(ownerToken: string, title: string) {
  const catalog = await den.callMcpTool(ownerToken, "list_skills", { query: title })
  const match = list(field(catalog.structured, "skills")).find((skill) => skill.title === title)
  return text(match?.name, "catalog name")
}

async function usageRows() {
  const [[usage], [audit]] = await Promise.all([
    db.$primary.select({ count: count() }).from(CapabilityUsageEventTable),
    db.$primary.select({ count: count() }).from(AuditOperationTable),
  ])
  assert.ok(usage && audit)
  return { skillUses: usage.count, auditOperations: audit.count }
}

before(async () => {
  assert.equal((await den.asPlatformAdmin("PUT", libraryFlag, { enabled: true })).status, 200)
  const workspace = await den.createOrg(await den.signUp("Workspace owner"), "Reference workspace")
  const reader = await den.newMember(workspace.owner, workspace.orgId, "Library reader")
  const other = await den.createOrg(await den.signUp("Other workspace owner"), "Other reference workspace")
  await publish(workspace.owner, workspace.orgId, {
    name: guideTitle, rawSourceText: guideMarkdown, readerId: reader.memberId, needsSetup: true,
    files: [{ path: guidePath, text: guideText }, { path: binaryPath, base64: binary.toString("base64") }],
  })
  await publish(workspace.owner, workspace.orgId, {
    name: largeTitle, rawSourceText: largeMarkdown, readerId: reader.memberId, files: [{ path: largePath, text: largeFile }],
  })
  await publish(workspace.owner, workspace.orgId, {
    name: privateTitle, rawSourceText: markdown(privateTitle, "A private reference.", "Private content."),
    files: [{ path: guidePath, text: "Private file content." }],
  })
  await publish(other.owner, other.orgId, {
    name: foreignTitle, rawSourceText: markdown(foreignTitle, "Another workspace's reference.", "Other workspace content."),
    files: [{ path: guidePath, text: "Other workspace file content." }],
  })
  const ownerToken = await den.mintMcpToken(workspace.owner, workspace.orgId)
  const otherOwnerToken = await den.mintMcpToken(other.owner, other.orgId)
  guideName = await catalogName(ownerToken, guideTitle)
  largeName = await catalogName(ownerToken, largeTitle)
  privateName = await catalogName(ownerToken, privateTitle)
  foreignName = await catalogName(otherOwnerToken, foreignTitle)
  const agentGuide = await den.callMcpTool(ownerToken, "get_skill", { name: guideName })
  assert.equal(field(agentGuide.body, "error"), "skill_needs_setup", "the regular Agent reader blocks on connection setup")
  token = await authorize(reader, workspace.orgId, libraryResource, libraryScope)
  usageBefore = await usageRows()
})

async function call(name: string, args: Record<string, unknown> = {}) {
  return result(await rpc(token, "tools/call", { name, arguments: args }))
}

function fallback(reply: unknown) {
  const content = list(field(reply, "content"))
  assert.equal(content.length, 1)
  assert.equal(content[0]?.type, "text")
  return text(content[0]?.text, "text fallback")
}

function refusal(message: string) {
  return { isError: true, content: [{ type: "text", text: message }] }
}

function success(reply: unknown) {
  assert.notEqual(field(reply, "isError"), true)
  const structured = field(reply, "structuredContent")
  assert.ok(structured)
  return structured
}

test("the Library advertises the three read-only skill tools and rejects extra arguments", async () => {
  const tools = list(field(result(await rpc(token, "tools/list")), "tools"))
  for (const [name, title, properties] of [
    ["list_skills", "List skills", ["limit", "query"]],
    ["get_skill", "Read skill document", ["name"]],
    ["get_skill_file", "Read skill file", ["file", "name"]],
  ] satisfies [string, string, string[]][]) {
    const tool = tools.find((tool) => tool.name === name)
    assert.ok(tool)
    assert.equal(tool.title, title)
    assert.match(text(tool.description, "tool description"), /^Returns /)
    assert.deepEqual(tool.annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false })
    assert.equal(field(tool.inputSchema, "type"), "object")
    assert.equal(field(tool.inputSchema, "additionalProperties"), false)
    assert.deepEqual(Object.keys(field(tool.inputSchema, "properties") ?? {}).sort(), properties)
    assert.equal(field(tool.outputSchema, "type"), "object")
    assert.equal(field(await call(name, { name: guideName, file: guidePath, extra: true }), "isError"), true)
  }
  const listed = tools.find((tool) => tool.name === "list_skills")
  assert.equal(field(listed?.inputSchema, "properties", "limit", "default"), 50)
  assert.equal(field(listed?.inputSchema, "properties", "limit", "maximum"), 100)
  assert.equal(field(await call("list_skills", { limit: 101 }), "isError"), true)
})

test("the skill catalog lists only the member's two shared skills and supports case-insensitive filtering and limits", async () => {
  const reply = await call("list_skills")
  const catalog = success(reply)
  const guide = { name: guideName, title: guideTitle, description: guideDescription }
  const large = { name: largeName, title: largeTitle, description: "A long reference with a supporting file." }
  assert.deepEqual(catalog, { skills: [large, guide], total: 2, truncated: false })
  assert.deepEqual(JSON.parse(fallback(reply)), catalog)
  for (const query of [" APPROVED REFERENCE ", guideTitle.toUpperCase(), guideName.toUpperCase()]) {
    assert.deepEqual(success(await call("list_skills", { query })), { skills: [guide], total: 1, truncated: false })
  }
  assert.deepEqual(success(await call("list_skills", { query: "reference", limit: 1 })), { skills: [large], total: 2, truncated: true })
  for (const query of [foreignTitle, privateTitle, "create-skill", "plugin"]) {
    assert.deepEqual(success(await call("list_skills", { query })), { skills: [], total: 0, truncated: false })
  }
})

test("a readable skill returns the saved Markdown and file paths even when a connector needs setup", async () => {
  const reply = await call("get_skill", { name: guideName })
  assert.deepEqual(success(reply), {
    name: guideName, title: guideTitle, description: guideDescription, content: guideMarkdown, truncated: false,
    files: [{ path: binaryPath, size: binary.length }, { path: guidePath, size: Buffer.byteLength(guideText) }],
  })
  assert.ok(fallback(reply).startsWith(guideMarkdown))
  assert.ok(fallback(reply).includes(`- ${guidePath} (${Buffer.byteLength(guideText)} bytes)`))
})

test("a listed file returns its text or, for a binary file, metadata without any bytes", async () => {
  const guide = await call("get_skill_file", { name: guideName, file: guidePath })
  assert.deepEqual(success(guide), {
    name: guideName, file: { path: guidePath, size: Buffer.byteLength(guideText), mimeType: "text/markdown", binary: false },
    content: guideText, truncated: false,
  })
  assert.equal(fallback(guide), guideText)

  const asset = await call("get_skill_file", { name: guideName, file: binaryPath })
  assert.deepEqual(success(asset), {
    name: guideName, file: { path: binaryPath, size: binary.length, mimeType: "image/png", binary: true }, truncated: false,
  })
  assert.equal(fallback(asset), `This supporting file is not text (image/png, ${binary.length} bytes).`)
})

test("unshared, foreign and missing skills and unlisted file paths do not disclose what exists", async () => {
  const noSkill = refusal("This skill is not available to you.")
  const noFile = refusal("This supporting file is not available to you.")
  for (const name of [missingName, privateName, foreignName, "create-skill"]) {
    assert.deepEqual(await call("get_skill", { name }), noSkill)
    assert.deepEqual(await call("get_skill_file", { name, file: guidePath }), noFile)
  }
  for (const file of ["missing.md", "../references/guide.md", `./${guidePath}`, `/${guidePath}`, "%2e%2e/references/guide.md", largePath]) {
    assert.deepEqual(await call("get_skill_file", { name: guideName, file }), noFile)
  }
})

test("oversized Markdown and supporting text are truncated without splitting characters", async () => {
  const document = await call("get_skill", { name: largeName })
  const documentOutput = success(document)
  assert.equal(field(documentOutput, "truncated"), true)
  assert.ok(field(documentOutput, "content") === largeMarkdown.slice(0, maxTextLength))
  assert.ok(fallback(document).includes("Text was truncated."))

  const file = await call("get_skill_file", { name: largeName, file: largePath })
  const fileOutput = success(file)
  assert.equal(field(fileOutput, "truncated"), true)
  assert.ok(field(fileOutput, "content") === largeFile.slice(0, maxTextLength - 1))
  assert.ok(fallback(file).endsWith("\n\nText was truncated."))
})

test("the Library skill calls do not write capability usage or audit operations", async () => {
  assert.deepEqual(await usageRows(), usageBefore)
})
