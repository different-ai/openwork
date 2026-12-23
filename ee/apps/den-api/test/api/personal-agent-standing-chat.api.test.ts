import assert from "node:assert/strict"
import { after, test } from "node:test"
import { personalAgentChatTurnResponseSchema, personalAgentDetailSchema, personalAgentStandingChatSchema } from "@openwork/types/den/personal-agents"
import { bootDen, field, startFakeHttpServer, startFakeMcpServer, summary, text } from "./harness.js"
import { gatewayFixtureEnv, grantGatewayModels, stubPublicModelCatalog } from "./gateway-fixture.js"

const restoreCatalog = stubPublicModelCatalog()
const owners = new Map<string, string>()
const computers: unknown[] = []
const filesFlags: unknown[] = []
const sessionInputs: unknown[] = []
const prepared: { session: string; title: string; instructions: string }[] = []
const savedFilesBySession = new Map<string, Array<{ id: string; name: string; mediaType: string; size: number; source: "agent" | "user"; createdAt: number; content: string }>>()
const sent: { session: string; id: string; token: string; status: "running" | "completed" }[] = []
const runner = await startFakeHttpServer((request, raw, response) => {
  const url = new URL(request.url ?? "/", "http://runner")
  const parts = url.pathname.split("/")
  const session = parts[3] ?? ""
  response.setHeader("content-type", "application/json")
  if (request.method === "PUT") {
    const body: unknown = JSON.parse(raw)
    assert.equal(field(body, "profile"), "agent_chat")
    owners.set(session, text(field(body, "owner"), "chat owner"))
    computers.push(field(body, "computer"))
    filesFlags.push(field(body, "files"))
    sessionInputs.push(body)
    if (field(body, "title") !== undefined) {
      prepared.push({ session, title: text(field(body, "title"), "chat title"), instructions: text(field(body, "instructions"), "chat instructions") })
    }
    const engine = field(body, "engine")
    response.writeHead(201).end(JSON.stringify({ id: session, profile: "agent_chat", ...(engine === "pi-durable" ? { engine } : {}) }))
    return
  }
  if (request.method === "POST") {
    if (parts[4] === "desktop" && parts[5] === "viewer") {
      response.end(JSON.stringify({ state: "paused" }))
      return
    }
    const body: unknown = JSON.parse(raw)
    assert.equal(field(body, "credentials", "mcpToken"), undefined)
    assert.match(text(field(body, "credentials", "resumeGrant"), "resume grant"), /^hrg_[A-Za-z0-9_-]{43}$/)
    sent.push({ session, id: text(field(body, "messageId"), "turn id"), token: text(field(body, "credentials", "agentChatToken"), "chat token"), status: "running" })
    response.writeHead(202).end(JSON.stringify({ state: "accepted", turn: { profile: "agent_chat" } }))
    return
  }
  if (parts[4] === "saved-files") {
    const list = savedFilesBySession.get(session) ?? []
    const fileId = parts[5]
    if (!fileId) {
      response.end(JSON.stringify({ files: list.map(({ content: _content, ...meta }) => meta) }))
      return
    }
    const found = list.find((entry) => entry.id === fileId)
    if (!found) {
      response.writeHead(404).end(JSON.stringify({ error: "unknown_file" }))
      return
    }
    if (parts[6] === "preview") {
      if (parts[7] === "1") {
        response.setHeader("content-type", "image/png")
        response.end(Buffer.from("png-bytes"))
        return
      }
      if (!parts[7]) {
        response.end(JSON.stringify({ pages: 1, width: 800, height: 1000 }))
        return
      }
      response.writeHead(404).end(JSON.stringify({ error: "unknown_page" }))
      return
    }
    response.setHeader("content-type", found.mediaType)
    response.setHeader("x-file-name", encodeURIComponent(found.name))
    response.end(found.content)
    return
  }
  if (owners.has(session)) assert.equal(url.searchParams.get("expectedOwner"), owners.get(session))
  const messageId = url.searchParams.get("messageId")
  const matches = sent.filter((entry) => entry.session === session && (!messageId || entry.id === messageId))
  const messages = matches.filter((entry) => entry.status === "completed").flatMap((entry) => [
    { role: "assistant", messageId: entry.id, text: "", toolCalls: [{ id: "tracker-call", name: "read_ticket", input: { secret: "fixture secret" } }] },
    { role: "tool", messageId: entry.id, callId: "tracker-call", name: "read_ticket", isError: false, output: "fixture output" },
    { role: "assistant", messageId: entry.id, text: "Private reply", toolCalls: [] },
  ])
  response.end(JSON.stringify({ turns: matches.map((turn) => ({ messageId: turn.id, status: turn.status, error: null })), messages, finalAssistantText: "Private reply" }))
})
const connector = await startFakeMcpServer({ tools: [{ name: "read_ticket", description: "Read a tracker ticket", annotations: { readOnlyHint: true }, text: "Tracker result" }] })
const den = await bootDen({ env: { ...gatewayFixtureEnv, DEN_DEPLOYMENT: "cloud", DEN_HEADLESS_RUNNER_URL: runner.url, DEN_HEADLESS_RUNNER_TOKEN: "fixture-runner-token-at-least-thirty-two-characters" } })
after(async () => { await den.close(); await connector.close(); await runner.close(); restoreCatalog() })

function call(token: string, name: string, args: object, endpoint = "/mcp/agent-chat") {
  return den.request(token, "POST", endpoint, { headers: { accept: "application/json, text/event-stream" },
    body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } } })
}

function result(response: Awaited<ReturnType<typeof call>>) {
  const line = response.text.split("\n").find((entry) => entry.startsWith("data:"))
  const envelope: unknown = line ? JSON.parse(line.slice(5)) : response.body
  return field(envelope, "result")
}

test("standing chat keeps a private serialized thread and dispatches approved connectors only on a later turn", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Agent Owner", "owner@acme.test"), "Standing chat fixture")
  const teammate = await den.newMember(owner, orgId, "Teammate")
  const asOwner = den.as(owner, orgId)
  const asTeammate = den.as(teammate, orgId)
  await grantGatewayModels(den, owner, orgId, [owner, teammate])
  assert.equal((await den.setFeature(orgId, "personalAgents", true)).status, 200)
  const created = await asOwner("POST", "/v1/personal-agents", { name: "Tracker assistant", brief: "Answer questions about the tracker." })
  assert.equal(created.status, 201, summary(created))
  const path = `/v1/personal-agents/${personalAgentDetailSchema.parse(created.body).agent.id}`
  const chat = `${path}/standing-chat`
  const createdConnection = await asOwner("POST", "/v1/mcp-connections", {
    name: "Tracker", url: `${connector.url}/mcp`, authType: "none", credentialMode: "shared", access: { orgWide: true, memberIds: [], teamIds: [] },
  })
  assert.equal(createdConnection.status, 200, summary(createdConnection))
  const connectionId = text(field(createdConnection.body, "id"), "connection id")
  assert.equal((await asOwner("PUT", `${path}/shares/${teammate.memberId}`, { role: "collaborator" })).status, 200)
  const message = { clientMessageId: "first", message: "Look up the ticket." }
  assert.equal((await asOwner("POST", chat, { ...message, sessionId: "from-client" })).status, 400)
  const concurrent = await Promise.all([asOwner("POST", chat, message), asOwner("POST", chat, message)])
  for (const response of concurrent) assert.equal(response.status, 202, summary(response))
  const [first, repeat] = concurrent.map((response) => personalAgentChatTurnResponseSchema.parse(response.body).turn)
  assert.equal(repeat.id, first.id)
  assert.equal(sent.length, 1)
  const firstRun = sent[0]
  assert.equal(firstRun.id, first.id)
  assert.equal((await asOwner("POST", chat, { ...message, message: "Changed" })).status, 409)
  assert.equal((await asOwner("POST", chat, { ...message, clientMessageId: "second" })).status, 409)
  assert.deepEqual(personalAgentStandingChatSchema.parse((await asTeammate("GET", chat)).body).turns, [])

  assert.equal((await call(await den.mintMcpToken(owner, orgId), "search_capabilities", { query: "tracker" })).status, 403)
  for (const endpoint of ["/mcp", "/mcp/agent", `/mcp/agent/connections/${connectionId}`]) {
    assert.equal((await call(firstRun.token, "search_capabilities", { query: "tracker" }, endpoint)).status, 403)
  }
  const args = { name: `mcp:${connectionId}:read_ticket`, body: {} }
  const blocked = await call(firstRun.token, "execute_capability", args)
  assert.equal(field(result(blocked), "isError"), true, blocked.text)
  assert.equal(connector.wire.filter((call) => call.rpcMethod === "tools/call").length, 0)
  const asked = await call(firstRun.token, "request_agent_connector_access", { connectionName: "Tracker", action: "read_ticket" })
  const approvalId = text(field(result(asked), "structuredContent", "requestId"), asked.text)
  assert.equal((await asOwner("POST", `${path}/requests/${approvalId}/decision`, { decision: "allow_once" })).status, 200)
  assert.equal(field(result(await call(firstRun.token, "execute_capability", args)), "isError"), true)
  firstRun.status = "completed"
  const history = personalAgentStandingChatSchema.parse((await asOwner("GET", chat)).body).turns
  assert.equal(history[0]?.reply, "Private reply")
  assert.equal(history[0]?.status, "succeeded")
  assert.deepEqual(history[0]?.parts, [
    { type: "tool", id: "tracker-call", name: "read_ticket", status: "completed", input: null, output: null, error: null, truncated: false },
    { type: "text", text: "Private reply" },
  ])
  assert.deepEqual(personalAgentStandingChatSchema.parse((await asTeammate("GET", chat)).body).turns, [])
  assert.equal((await call(firstRun.token, "execute_capability", args)).status, 403)

  const continued = await asOwner("POST", chat, { clientMessageId: "second", message: "I approved it; continue." })
  assert.equal(continued.status, 202, summary(continued))
  assert.equal(sent.length, 2)
  assert.equal(sent[1].session, firstRun.session)
  assert.equal(field(result(await call(sent[1].token, "execute_capability", args)), "isError"), false)
  assert.equal(field(result(await call(sent[1].token, "execute_capability", args)), "isError"), true)
  assert.equal(connector.wire.filter((call) => call.rpcMethod === "tools/call").length, 1)
  assert.equal((await den.setFeature(orgId, "personalAgents", false)).status, 200)
  assert.equal((await call(sent[1].token, "execute_capability", args)).status, 403)
  assert.equal((await asOwner("GET", chat)).status, 404)
})

test("an agent keeps its own memory, name and brief from chat without approval, while others' changes wait for the owner", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Invoice Owner", "invoices@acme.test"), "Agent self-edit fixture")
  const manager = await den.newMember(owner, orgId, "Invoice Manager")
  const teammate = await den.newMember(owner, orgId, "Invoice Teammate")
  const asOwner = den.as(owner, orgId)
  await grantGatewayModels(den, owner, orgId, [owner, manager, teammate])
  assert.equal((await den.setFeature(orgId, "personalAgents", true)).status, 200)
  const created = await asOwner("POST", "/v1/personal-agents", { name: "New agent", brief: "You have no job yet." })
  assert.equal(created.status, 201, summary(created))
  const agentId = personalAgentDetailSchema.parse(created.body).agent.id
  const path = `/v1/personal-agents/${agentId}`
  assert.equal((await asOwner("PUT", `${path}/shares/${manager.memberId}`, { role: "manager" })).status, 200)
  assert.equal((await asOwner("PUT", `${path}/shares/${teammate.memberId}`, { role: "collaborator" })).status, 200)
  const turn = async (as: typeof asOwner, clientMessageId: string) => {
    const before = sent.length
    const response = await as("POST", `${path}/standing-chat`, { clientMessageId, message: "You track invoices. Remember they are due on Fridays." })
    assert.equal(response.status, 202, summary(response))
    assert.equal(sent.length, before + 1)
    return { entry: sent[before], prepared: prepared[prepared.length - 1] }
  }
  const finish = async (as: typeof asOwner, entry: (typeof sent)[number]) => {
    entry.status = "completed"
    assert.equal((await as("GET", `${path}/standing-chat`)).status, 200)
  }
  const reply = async (token: string, name: string, args: object) => {
    const response = await call(token, name, args)
    const content = field(result(response), "content")
    return { isError: field(result(response), "isError") === true, text: text(field(Array.isArray(content) ? content[0] : null, "text"), response.text) }
  }
  const tools = async (token: string) => {
    const response = await den.request(token, "POST", "/mcp/agent-chat", { headers: { accept: "application/json, text/event-stream" },
      body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} } })
    assert.equal(response.status, 200, summary(response))
    const line = response.text.split("\n").find((entry) => entry.startsWith("data:"))
    const listed = field(line ? JSON.parse(line.slice(5)) : response.body, "result", "tools")
    return Array.isArray(listed) ? listed.map((tool) => text(field(tool, "name"), "tool name")) : []
  }
  const detail = async () => personalAgentDetailSchema.parse((await asOwner("GET", path)).body)
  const requests = async () => {
    const items = field((await asOwner("GET", `${path}/requests`)).body, "items")
    return Array.isArray(items) ? items.filter((item) => field(item, "status") === "pending") : []
  }

  const ownerTurn = await turn(asOwner, "owner-first")
  assert.ok(ownerTurn.prepared.instructions.includes("agent_update_self"), ownerTurn.prepared.instructions)
  assert.ok(ownerTurn.prepared.instructions.includes("agent_remember"), ownerTurn.prepared.instructions)
  assert.ok(!ownerTurn.prepared.instructions.includes("agent_note_progress"), ownerTurn.prepared.instructions)
  const listed = await tools(ownerTurn.entry.token)
  assert.ok(listed.includes("agent_remember") && listed.includes("agent_update_self"), listed.join(", "))
  assert.ok(!listed.includes("agent_note_progress"), listed.join(", "))
  const throughOpenWork = await call(ownerTurn.entry.token, "execute_capability", { name: "updatePersonalAgent", path: { id: agentId }, body: { name: "Blocked" } })
  assert.equal(field(result(throughOpenWork), "isError"), true, throughOpenWork.text)
  assert.deepEqual(await reply(ownerTurn.entry.token, "agent_remember", { note: "Invoices are due on Fridays." }), { isError: false, text: "Saved the note for future runs and chats." })
  assert.deepEqual(await reply(ownerTurn.entry.token, "agent_update_self", { name: "Invoice tracker", brief: "Track invoices and flag late ones." }), {
    isError: false, text: "Renamed this agent to Invoice tracker. The new brief is waiting for the owner's approval. It has not been changed yet.",
  })
  assert.notEqual((await detail()).revision.brief, "Track invoices and flag late ones.")
  const [briefRequest] = await requests()
  assert.equal(field(briefRequest, "change", "brief"), "Track invoices and flag late ones.")
  assert.equal((await asOwner("POST", `${path}/requests/${field(briefRequest, "id")}/decision`, { decision: "approve" })).status, 200)
  const updated = await detail()
  assert.equal(updated.agent.name, "Invoice tracker")
  assert.equal(updated.revision.brief, "Track invoices and flag late ones.")
  assert.equal(field((await asOwner("GET", `${path}/memory`)).body, "notes"), "- Invoices are due on Fridays.")
  assert.deepEqual(await requests(), [])
  await finish(asOwner, ownerTurn.entry)

  const asManager = den.as(manager, orgId)
  const managerTurn = await turn(asManager, "manager-first")
  assert.deepEqual(await reply(managerTurn.entry.token, "agent_update_self", { name: "Invoice desk", brief: "Only flag invoices over a week late." }), {
    isError: false, text: "Renamed this agent to Invoice desk. The new brief is waiting for the owner's approval. It has not been changed yet.",
  })
  assert.deepEqual(await reply(managerTurn.entry.token, "agent_remember", { note: "Post in the finance channel." }), { isError: false, text: "Saved the note for future runs and chats." })
  await finish(asManager, managerTurn.entry)

  const asTeammate = den.as(teammate, orgId)
  const teammateTurn = await turn(asTeammate, "teammate-first")
  assert.deepEqual(await reply(teammateTurn.entry.token, "agent_update_self", { name: "Teammate's tracker" }), {
    isError: true, text: "Only the owner or a manager can rename this agent. Nothing was changed.",
  })
  assert.deepEqual(await reply(teammateTurn.entry.token, "agent_remember", { note: "Teammate prefers summaries." }), {
    isError: false, text: "The note is waiting for the owner's approval. It has not been saved yet.",
  })
  await finish(asTeammate, teammateTurn.entry)

  const kept = await detail()
  assert.equal(kept.agent.name, "Invoice desk")
  assert.equal(kept.revision.brief, "Track invoices and flag late ones.")
  assert.equal(field((await asOwner("GET", `${path}/memory`)).body, "notes"), "- Invoices are due on Fridays.\n- Post in the finance channel.")
  const waiting = await requests()
  assert.equal(waiting.length, 2, JSON.stringify(waiting))
  assert.ok(waiting.some((item) => field(item, "change", "brief") === "Only flag invoices over a week late."), JSON.stringify(waiting))
  assert.ok(waiting.some((item) => field(item, "change", "memoryNote") === "Teammate prefers summaries."), JSON.stringify(waiting))

  const next = await turn(asOwner, "owner-second")
  assert.equal(next.prepared.title, "Invoice desk")
  assert.ok(next.prepared.instructions.includes("Agent brief:\nTrack invoices and flag late ones."), next.prepared.instructions)
  assert.ok(next.prepared.instructions.includes('<file name="memory/notes.md">\n- Invoices are due on Fridays.\n- Post in the finance channel.\n</file>'), next.prepared.instructions)
  for (const part of [undefined, "memory"]) {
    const grant = await asOwner("POST", "/v1/record-permissions", {
      record: { kind: "agent", id: agentId, part }, who: { kind: "agent", id: agentId }, access: "write", asksFirst: true,
    })
    assert.equal(grant.status, 200, summary(grant))
  }
  assert.equal((await reply(next.entry.token, "agent_update_self", { name: "Needs review" })).isError, true)
  assert.equal((await detail()).agent.name, "Invoice desk")
  assert.match((await reply(next.entry.token, "agent_remember", { note: "Needs review" })).text, /waiting for the owner's approval/)
  assert.equal(field((await asOwner("GET", `${path}/memory`)).body, "notes"), "- Invoices are due on Fridays.\n- Post in the finance channel.")
  await finish(asOwner, next.entry)
})

test("OpenWork's own tools start off for an agent: its owner gives it one tool, one use, or the whole connection, and an admin can block it", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Routine Owner", "routines@acme.test"), "OpenWork tools fixture")
  const asOwner = den.as(owner, orgId)
  await grantGatewayModels(den, owner, orgId, [owner])
  assert.equal((await den.setFeature(orgId, "personalAgents", true)).status, 200)
  const created = await asOwner("POST", "/v1/personal-agents", { name: "Pipeline assistant", brief: "Keep the pipeline tidy." })
  assert.equal(created.status, 201, summary(created))
  const agentId = personalAgentDetailSchema.parse(created.body).agent.id
  const path = `/v1/personal-agents/${agentId}`
  const chat = `${path}/standing-chat`
  const names = (response: Awaited<ReturnType<typeof call>>) => {
    const content = field(result(response), "content")
    const payload: unknown = JSON.parse(text(field(Array.isArray(content) ? content[0] : null, "text"), response.text))
    const matches = field(payload, "matches")
    const off = field(payload, "offConnectors")
    return {
      matches: Array.isArray(matches) ? matches.map((match) => text(field(match, "name"), "match name")) : [],
      off: Array.isArray(off) ? off.map((name) => text(name, "connector name")) : [],
    }
  }
  const turn = async (clientMessageId: string) => {
    const before = sent.length
    const response = await asOwner("POST", chat, { clientMessageId, message: "Add a routine that lists the pipeline every morning." })
    assert.equal(response.status, 202, summary(response))
    assert.equal(sent.length, before + 1)
    return sent[before]
  }
  const finish = async (entry: (typeof sent)[number]) => {
    entry.status = "completed"
    assert.equal((await asOwner("GET", chat)).status, 200)
  }
  const routine = { name: "createPersonalAgentRoutine", path: { id: agentId }, body: {
    name: "Morning pipeline", instructions: "List every open deal.", schedule: { kind: "daily", timezone: "America/Los_Angeles", hour: 8, minute: 0 },
  } }
  const errorText = (response: Awaited<ReturnType<typeof call>>) => JSON.stringify(result(response))

  const pendingRoutine = async () => {
    const items = field((await asOwner("GET", `${path}/requests`)).body, "items")
    const waiting = Array.isArray(items) ? items.find((item) => field(item, "status") === "pending" && field(item, "toolName") === "createPersonalAgentRoutine") : null
    return text(field(waiting, "id"), "a pending request to add the routine")
  }

  const openWorkTools = async () => {
    const connections = field((await asOwner("GET", `${path}/tools`)).body, "connections")
    const openWork: unknown = Array.isArray(connections) ? connections[0] : null
    assert.equal(field(openWork, "name"), "OpenWork")
    return openWork
  }
  const search = async (token: string, query = "agent routine") => names(await call(token, "search_capabilities", { query }))
  const list = (token: string) => call(token, "execute_capability", { name: "listPersonalAgentRoutines", path: { id: agentId } })
  const ask = async (token: string, action: string, connectionName = "OpenWork") => {
    const asked = await call(token, "request_agent_connector_access", { connectionName, action })
    return text(field(result(asked), "structuredContent", "requestId"), asked.text)
  }
  const decide = (requestId: string, decision: string) => asOwner("POST", `${path}/requests/${requestId}/decision`, { decision })

  const start = await openWorkTools()
  assert.equal(field(start, "blocked"), true)
  assert.equal(field(start, "onlyChosenTools"), false)
  const startTools = field(start, "tools")
  assert.ok(Array.isArray(startTools) && startTools.some((tool) => field(tool, "name") === "listPersonalAgentRoutines" && field(tool, "access") === "block"), JSON.stringify(startTools).slice(0, 400))
  for (const blockedName of ["archiveAutomation", "deactivateAutomation", "updateAutomation", "createCloudAutomation", "copySharedAutomation", "createPersonalAgent", "duplicatePersonalAgent", "sharePersonalAgent", "unsharePersonalAgent", "getPersonalAgentStandingChat", "sendPersonalAgentStandingChatMessage"]) {
    assert.ok(Array.isArray(startTools) && !startTools.some((tool) => field(tool, "name") === blockedName), `unapprovable tool ${blockedName} should not appear in agent tool catalog`)
  }
  assert.ok(Array.isArray(startTools) && startTools.some((tool) => field(tool, "name") === "listAutomations"), "read-only automation listing should stay in agent tool catalog")

  const payloadOf = (response: Awaited<ReturnType<typeof call>>): unknown => {
    const content = field(result(response), "content")
    return JSON.parse(text(field(Array.isArray(content) ? content[0] : null, "text"), response.text))
  }
  const offTools = async (token: string, query: string) => {
    const tools = field(payloadOf(await call(token, "search_capabilities", { query })), "offTools")
    return Array.isArray(tools) ? tools.map((tool) => `${text(field(tool, "connector"), "connector")}:${text(field(tool, "tool"), "tool")}`) : []
  }
  const readSkill = (token: string) => call(token, "execute_capability", { name: "skill:create-skill" })

  const first = await turn("openwork-first")
  const closed = await search(first.token)
  assert.deepEqual(closed.matches, [])
  assert.ok(closed.off.includes("OpenWork"), JSON.stringify(closed))
  assert.ok((await offTools(first.token, "list agent routines")).includes("OpenWork:listPersonalAgentRoutines"))
  assert.ok((await offTools(first.token, "list automations")).includes("OpenWork:listAutomations"))
  assert.ok(!(await offTools(first.token, "archive automation")).includes("OpenWork:archiveAutomation"))
  assert.ok(!(await offTools(first.token, "deactivate automation")).includes("OpenWork:deactivateAutomation"))
  assert.ok(!(await offTools(first.token, "create agent")).includes("OpenWork:createPersonalAgent"))
  assert.ok(!(await offTools(first.token, "duplicate agent")).includes("OpenWork:duplicatePersonalAgent"))
  assert.ok(!(await offTools(first.token, "share agent")).includes("OpenWork:sharePersonalAgent"))
  for (const [action, expected] of [
    ["archiveAutomation", /cannot change Automations/],
    ["Archive an Automation", /cannot change Automations/],
    ["deactivateAutomation", /cannot change Automations/],
    ["createPersonalAgent", /cannot make another agent/],
    ["duplicatePersonalAgent", /cannot make another agent/],
    ["sharePersonalAgent", /cannot change who it is shared with/],
    ["getPersonalAgentStandingChat", /private agent chat/],
    ["sendPersonalAgentStandingChatMessage", /private agent chat/],
  ] as const) {
    const refused = await call(first.token, "request_agent_connector_access", { connectionName: "OpenWork", action })
    assert.equal(field(result(refused), "structuredContent", "status"), "unavailable", refused.text)
    assert.match(text(field(result(refused), "structuredContent", "message"), refused.text), expected)
  }
  assert.deepEqual(field((await asOwner("GET", `${path}/requests`)).body, "items"), [])
  assert.ok((await offTools(first.token, "create a skill")).includes("Skills:skill:create-skill"))
  assert.equal(field(payloadOf(await call(first.token, "search_capabilities", { query: "skills" })), "skills"), undefined)
  assert.equal(field(result(await readSkill(first.token)), "isError"), true)
  assert.equal((await decide(await ask(first.token, "skill:create-skill", "Skills"), "always_allow")).status, 200)
  assert.equal(field(result(await list(first.token)), "isError"), true)
  const listAsk = await ask(first.token, "listPersonalAgentRoutines")
  const items = field((await asOwner("GET", `${path}/requests`)).body, "items")
  const waiting: unknown = Array.isArray(items) ? items.find((item) => field(item, "id") === listAsk) : null
  assert.deepEqual(field(waiting, "canDecide"), ["deny", "allow_once", "always_allow", "turn_on"])
  assert.equal((await decide(listAsk, "always_allow")).status, 200)
  const picked = personalAgentDetailSchema.parse((await asOwner("GET", path)).body).revision.toolPolicy
  assert.deepEqual(picked, { connections: { openwork: "ask", skills: "ask" }, tools: { openwork: { listPersonalAgentRoutines: "allow" }, skills: { "skill:create-skill": "allow" } } })
  const limited = await openWorkTools()
  assert.equal(field(limited, "blocked"), true)
  assert.equal(field(limited, "onlyChosenTools"), true)
  await finish(first)

  const second = await turn("openwork-second")
  const listed = field(payloadOf(await call(second.token, "search_capabilities", { query: "skills" })), "skills")
  assert.ok(Array.isArray(listed) && listed.some((skill) => field(skill, "name") === "skill:create-skill"), JSON.stringify(listed))
  assert.ok(!Array.isArray(listed) || !listed.some((skill) => field(skill, "name") === "skill:build-an-app"), JSON.stringify(listed))
  assert.ok(!(await offTools(second.token, "create a skill")).includes("Skills:skill:create-skill"))
  assert.ok((await offTools(second.token, "build an app")).includes("Skills:skill:build-an-app"))
  const skillRead = await readSkill(second.token)
  assert.equal(field(result(skillRead), "isError"), false, skillRead.text)
  assert.match(skillRead.text, /name: create-skill/)
  assert.ok(!(await offTools(second.token, "list agent routines")).includes("OpenWork:listPersonalAgentRoutines"))
  assert.ok((await offTools(second.token, "add agent routine")).includes("OpenWork:createPersonalAgentRoutine"))
  assert.deepEqual((await search(second.token, "list agent routines")).matches, ["listPersonalAgentRoutines"])
  assert.equal(field(result(await list(second.token)), "isError"), false)
  assert.equal(field(result(await call(second.token, "execute_capability", routine)), "isError"), true)
  assert.deepEqual(personalAgentDetailSchema.parse((await asOwner("GET", path)).body).routines, [])
  assert.equal((await decide(await ask(second.token, "createPersonalAgentRoutine"), "allow_once")).status, 200)
  await finish(second)

  const third = await turn("openwork-third")
  const made = await call(third.token, "execute_capability", routine)
  assert.equal(field(result(made), "isError"), false, made.text)
  assert.deepEqual(personalAgentDetailSchema.parse((await asOwner("GET", path)).body).routines.map(({ name }) => name), ["Morning pipeline"])
  assert.equal(field(result(await call(third.token, "execute_capability", routine)), "isError"), true)
  await finish(third)

  const chosenInPanel = await asOwner("PATCH", path, { toolPolicy: { connections: { openwork: "ask" }, tools: { openwork: { listPersonalAgentRoutines: "ask" } } } })
  assert.equal(chosenInPanel.status, 200, summary(chosenInPanel))
  const asksFirst = await turn("openwork-asks-first")
  assert.match(errorText(await list(asksFirst.token)), /needs a yes from a person first/)
  await finish(asksFirst)

  const on = await asOwner("PATCH", path, { toolPolicy: { connections: { openwork: "allow" }, tools: {} } })
  assert.equal(on.status, 200, summary(on))
  assert.equal(field(await openWorkTools(), "blocked"), false)
  const fourth = await turn("openwork-fourth")
  const open = await search(fourth.token)
  assert.ok(open.matches.includes("listPersonalAgentRoutines") && open.matches.includes("createPersonalAgentRoutine"), JSON.stringify(open))
  assert.ok(!open.off.includes("OpenWork"))
  const automationSearch = await search(fourth.token, "archive automation")
  assert.ok(!automationSearch.matches.includes("archiveAutomation"), JSON.stringify(automationSearch))
  assert.ok(!automationSearch.matches.includes("deactivateAutomation"), JSON.stringify(automationSearch))
  assert.ok(!(await search(fourth.token, "create agent")).matches.includes("createPersonalAgent"))
  assert.ok(!(await search(fourth.token, "duplicate agent")).matches.includes("duplicatePersonalAgent"))
  assert.ok(!(await search(fourth.token, "share agent")).matches.includes("sharePersonalAgent"))
  assert.equal(field(result(await list(fourth.token)), "isError"), false)
  assert.match(errorText(await call(fourth.token, "execute_capability", routine)), /needs a yes from a person first/)
  assert.equal((await decide(await pendingRoutine(), "deny")).status, 200)
  await finish(fourth)

  const adminBlock = await asOwner("PUT", "/v1/org/personal-agent-policy", { toolPolicy: { connections: { openwork: "block" }, tools: {} } })
  assert.equal(adminBlock.status, 200, summary(adminBlock))
  assert.equal(field(await openWorkTools(), "lockedByOrganization"), true)
  const blocked = await turn("openwork-admin-blocked")
  const shut = await search(blocked.token)
  assert.deepEqual(shut.matches, [])
  assert.ok(!shut.off.includes("OpenWork"), JSON.stringify(shut))
  assert.equal(field(result(await list(blocked.token)), "isError"), true)
  assert.equal(field(result(await call(blocked.token, "request_agent_connector_access", { connectionName: "OpenWork", action: "listPersonalAgentRoutines" })), "structuredContent", "status"), "unavailable")
  await finish(blocked)
  assert.equal((await asOwner("PUT", "/v1/org/personal-agent-policy", { toolPolicy: { connections: {}, tools: {} } })).status, 200)

  const fifth = await turn("openwork-fifth")
  const widened = await call(fifth.token, "execute_capability", { name: "updatePersonalAgent", path: { id: agentId }, body: { toolPolicy: { connections: {}, tools: {} } } })
  assert.match(errorText(widened), /cannot change what it is allowed to use or spend/)
  const another = await call(fifth.token, "execute_capability", { name: "createPersonalAgent", body: { name: "Second", brief: "Another agent." } })
  assert.match(errorText(another), /cannot make another agent/)
  const duplicated = await call(fifth.token, "execute_capability", { name: "duplicatePersonalAgent", path: { id: agentId } })
  assert.match(errorText(duplicated), /cannot make another agent/)
  const archivedAutomation = await call(fifth.token, "execute_capability", { name: "archiveAutomation", path: { id: "atm_00000000000000000000000000" } })
  assert.match(errorText(archivedAutomation), /cannot change Automations/)
  const readChat = await call(fifth.token, "execute_capability", { name: "getPersonalAgentStandingChat", path: { id: agentId } })
  assert.match(errorText(readChat), /private agent chat/)
  const sendChat = await call(fifth.token, "execute_capability", { name: "sendPersonalAgentStandingChatMessage", path: { id: agentId }, body: { clientMessageId: "agent-loop", message: "Hi" } })
  assert.match(errorText(sendChat), /private agent chat/)
  assert.deepEqual(personalAgentDetailSchema.parse((await asOwner("GET", path)).body).routines.map(({ name }) => name), ["Morning pipeline"])
})

test("a member's regular MCP chat can send a prompt to an agent's standing chat and read its reply", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Mention Owner", "mention-owner@acme.test"), "Standing chat MCP fixture")
  const asOwner = den.as(owner, orgId)
  await grantGatewayModels(den, owner, orgId, [owner])
  assert.equal((await den.setFeature(orgId, "personalAgents", true)).status, 200)
  const created = await asOwner("POST", "/v1/personal-agents", { name: "Status helper", brief: "Answer status questions." })
  assert.equal(created.status, 201, summary(created))
  const agentId = personalAgentDetailSchema.parse(created.body).agent.id

  const mcpToken = await den.mintMcpToken(owner, orgId)
  const searchRes = await den.callMcpTool(mcpToken, "search_capabilities", { query: "private chat agent message", limit: 15 })
  assert.equal(searchRes.isError, false, searchRes.raw)
  const matchNames = (field(searchRes.body, "matches") as Array<{ name?: string }> ?? []).map((entry) => entry.name)
  assert.ok(matchNames.includes("sendPersonalAgentStandingChatMessage"), JSON.stringify(matchNames))
  assert.ok(matchNames.includes("getPersonalAgentStandingChat"), JSON.stringify(matchNames))

  const before = sent.length
  const sentRes = await den.callMcpTool(mcpToken, "execute_capability", {
    name: "sendPersonalAgentStandingChatMessage",
    path: { id: agentId },
    body: { clientMessageId: "mcp-prompt-1", message: "What is the current status?" },
  })
  assert.equal(sentRes.isError, false, sentRes.raw)
  assert.equal(field(sentRes.body, "turn", "status"), "running")
  const entry = sent[before]
  assert.ok(entry)
  assert.equal(field(sentRes.body, "turn", "message"), "What is the current status?")
  entry.status = "completed"

  const readRes = await den.callMcpTool(mcpToken, "execute_capability", {
    name: "getPersonalAgentStandingChat",
    path: { id: agentId },
  })
  assert.equal(readRes.isError, false, readRes.raw)
  const turns = field(readRes.body, "turns") as Array<{ clientMessageId?: string; status?: string; reply?: string }>
  assert.equal(turns.at(-1)?.clientMessageId, "mcp-prompt-1")
  assert.equal(turns.at(-1)?.status, "succeeded")
  assert.equal(turns.at(-1)?.reply, "Private reply")
})

test("an agent's computer is a connector: offered only where the organization has computers, off until its owner turns it on, and an admin can block it", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Computer Owner", "computer@acme.test"), "Agent computer fixture")
  const asOwner = den.as(owner, orgId)
  await grantGatewayModels(den, owner, orgId, [owner])
  assert.equal((await den.setFeature(orgId, "personalAgents", true)).status, 200)
  const created = await asOwner("POST", "/v1/personal-agents", { name: "Numbers helper", brief: "Work through spreadsheets." })
  assert.equal(created.status, 201, summary(created))
  const path = `/v1/personal-agents/${personalAgentDetailSchema.parse(created.body).agent.id}`
  const listed = async () => {
    const connections = field((await asOwner("GET", `${path}/tools`)).body, "connections")
    return Array.isArray(connections) ? connections.find((connection) => field(connection, "connectionId") === "computer") : undefined
  }
  const turn = async (clientMessageId: string) => {
    const before = sent.length
    const response = await asOwner("POST", `${path}/standing-chat`, { clientMessageId, message: "Add up the totals in this sheet." })
    assert.equal(response.status, 202, summary(response))
    const entry = sent[before]
    assert.ok(entry)
    return { entry, computer: computers.at(-1) }
  }
  const finish = async (entry: (typeof sent)[number]) => {
    entry.status = "completed"
    assert.equal((await asOwner("GET", `${path}/standing-chat`)).status, 200)
  }
  const off = async (token: string) => {
    const content = field(result(await call(token, "search_capabilities", { query: "computer" })), "content")
    const names = field(JSON.parse(text(field(Array.isArray(content) ? content[0] : null, "text"), "search result")), "offConnectors")
    return Array.isArray(names) ? names : []
  }
  const ask = (token: string) => call(token, "request_agent_connector_access", { connectionName: "Computer" })

  const start = await listed()
  assert.equal(field(start, "name"), "Computer")
  assert.equal(field(start, "blocked"), true)
  const tools = field(start, "tools")
  assert.deepEqual(Array.isArray(tools) ? tools.map((tool) => [field(tool, "name"), field(tool, "write")]) : null, [["bash", false], ["look", false]])
  const first = await turn("computer-off")
  assert.equal(first.computer, false)
  assert.ok((await off(first.entry.token)).includes("Computer"))
  const asked = await ask(first.entry.token)
  const requestId = text(field(result(asked), "structuredContent", "requestId"), asked.text)
  assert.equal((await asOwner("POST", `${path}/requests/${requestId}/decision`, { decision: "turn_on" })).status, 200)
  assert.deepEqual(personalAgentDetailSchema.parse((await asOwner("GET", path)).body).revision.toolPolicy, { connections: { computer: "allow" }, tools: {} })
  await finish(first.entry)

  const second = await turn("computer-on")
  assert.equal(second.computer, true)
  assert.ok(!(await off(second.entry.token)).includes("Computer"))
  await finish(second.entry)

  assert.equal((await asOwner("PUT", "/v1/org/personal-agent-policy", { toolPolicy: { connections: { computer: "block" }, tools: {} } })).status, 200)
  assert.equal(field(await listed(), "lockedByOrganization"), true)
  const blocked = await turn("computer-admin-blocked")
  assert.equal(blocked.computer, false)
  assert.ok(!(await off(blocked.entry.token)).includes("Computer"))
  assert.equal(field(result(await ask(blocked.entry.token)), "structuredContent", "status"), "unavailable")
})

test("standing chat artifacts enable runner files, expose turn outputs, and gate artifact routes behind personalAgents", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Artifact Owner", "artifacts@acme.test"), "Agent artifacts fixture")
  const asOwner = den.as(owner, orgId)
  await grantGatewayModels(den, owner, orgId, [owner])
  assert.equal((await den.setFeature(orgId, "personalAgents", true)).status, 200)
  const created = await asOwner("POST", "/v1/personal-agents", { name: "Sales Coach", brief: "Prepare recaps and interactive summaries." })
  assert.equal(created.status, 201, summary(created))
  const agentId = personalAgentDetailSchema.parse(created.body).agent.id
  const chat = `/v1/personal-agents/${agentId}/standing-chat`
  const fileId = `fl_${"a".repeat(32)}`

  const before = sent.length
  const sentTurn = await asOwner("POST", chat, { clientMessageId: "artifact-turn", message: "Create a sales recap." })
  assert.equal(sentTurn.status, 202, summary(sentTurn))
  assert.equal(filesFlags.at(-1), true)
  const entry = sent[before]
  assert.ok(entry)
  savedFilesBySession.set(entry.session, [{
    id: fileId,
    name: "Weekly Recap.md",
    mediaType: "text/markdown",
    size: 27,
    source: "agent",
    createdAt: Date.now(),
    content: "# Weekly Recap\n\nDeals won.",
  }])
  entry.status = "completed"

  const thread = personalAgentStandingChatSchema.parse((await asOwner("GET", chat)).body)
  assert.equal(thread.turns.at(-1)?.outputs?.[0]?.id, fileId)
  assert.equal(thread.turns.at(-1)?.outputs?.[0]?.name, "Weekly Recap.md")

  const fileRes = await asOwner("GET", `${chat}/files/${fileId}`)
  assert.equal(fileRes.status, 200, summary(fileRes))
  assert.equal(fileRes.text, "# Weekly Recap\n\nDeals won.")

  const previewRes = await asOwner("GET", `${chat}/files/${fileId}/preview`)
  assert.equal(previewRes.status, 200, summary(previewRes))
  assert.equal(field(previewRes.body, "pages"), 1)

  const pageRes = await asOwner("GET", `${chat}/files/${fileId}/preview/1`)
  assert.equal(pageRes.status, 200)

  assert.equal((await den.setFeature(orgId, "personalAgents", false)).status, 200)
  assert.equal((await asOwner("GET", `${chat}/files/${fileId}`)).status, 404)
  assert.equal((await asOwner("GET", `${chat}/files/${fileId}/preview`)).status, 404)
  assert.equal((await asOwner("GET", chat)).status, 404)
})

test("Cloud standing chat turns and desktop viewers request the durable engine without a runner rollout", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Chat owner"), "Durable chat fixture")
  const asOwner = den.as(owner, orgId)
  await grantGatewayModels(den, owner, orgId, [owner])
  assert.equal((await den.setFeature(orgId, "personalAgents", true)).status, 200)
  const created = await asOwner("POST", "/v1/personal-agents", { name: "Notes agent", brief: "Help with notes." })
  assert.equal(created.status, 201, summary(created))
  const { id } = personalAgentDetailSchema.parse(created.body).agent
  const path = `/v1/personal-agents/${id}`
  const chat = `${path}/standing-chat`
  const viewerPath = `${chat}/desktop/viewer`
  const viewer = { view: "computer", control: false, wake: false, origin: "http://localhost:3005" } as const
  const policy = await asOwner("PATCH", path, { toolPolicy: { connections: { computer: "allow" }, tools: {} } })
  assert.equal(policy.status, 200, summary(policy))

  const org = await asOwner("GET", "/v1/org")
  assert.equal(org.status, 200, summary(org))
  assert.equal(field(org.body, "features", "runnerDurableEngine"), true)
  const catalog = await den.asPlatformAdmin("GET", "/v1/admin/features")
  assert.equal(catalog.status, 200, summary(catalog))
  const features = field(catalog.body, "features")
  assert.ok(Array.isArray(features), summary(catalog))
  assert.equal(features.some((feature) => field(feature, "key") === "runnerDurableEngine"), false)

  const beforeViewer = sessionInputs.length
  const opened = await asOwner("POST", viewerPath, viewer)
  assert.equal(opened.status, 200, summary(opened))
  assert.deepEqual(sessionInputs.slice(beforeViewer).map((input) => field(input, "engine")), ["pi-durable"])

  const beforeTurn = sessionInputs.length
  const beforeSend = sent.length
  const sentTurn = await asOwner("POST", chat, { clientMessageId: "durable-by-default", message: "Check the notes." })
  assert.equal(sentTurn.status, 202, summary(sentTurn))
  assert.deepEqual(sessionInputs.slice(beforeTurn).map((input) => field(input, "engine")), ["pi-durable"])
  const entry = sent[beforeSend]
  assert.ok(entry)
  entry.status = "completed"
  assert.equal((await asOwner("GET", chat)).status, 200)

  assert.equal((await den.setFeature(orgId, "personalAgents", false)).status, 200)
  const before = sessionInputs.length
  assert.equal((await asOwner("POST", viewerPath, viewer)).status, 404)
  assert.equal((await asOwner("POST", chat, { clientMessageId: "agents-off", message: "Check the notes." })).status, 404)
  assert.equal(sessionInputs.length, before)

  const { personalAgentAccess } = await import("../../src/personal-agents/access.js")
  const { openStandingChatDesktopViewer, sendStandingChat } = await import("../../src/personal-agents/standing-chat.js")
  const actor = { organizationId: orgId, memberId: owner.memberId, userId: owner.userId }
  const agent = await personalAgentAccess(actor, id, true)
  assert.ok(agent)
  assert.deepEqual(await openStandingChatDesktopViewer(actor, agent, viewer), { ok: true, data: { state: "paused" } })
  assert.equal(sessionInputs.length, before + 1)
  assert.equal(field(sessionInputs[before], "engine"), undefined)
  const sentBefore = sent.length
  const result = await sendStandingChat(actor, agent, { clientMessageId: "agents-off", message: "Check the notes." })
  assert.equal(result.turn?.status, "failed")
  assert.equal(sessionInputs.length, before + 2)
  assert.equal(field(sessionInputs[before + 1], "engine"), undefined)
  assert.equal(sent.length, sentBefore)
})

test("standing chat enforces the collaborator's model preference without borrowing the owner's grants or falling back", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Preference owner"), "Chat preference fixture")
  const teammate = await den.newMember(owner, orgId, "Preference collaborator")
  const asOwner = den.as(owner, orgId)
  const asTeammate = den.as(teammate, orgId)
  await grantGatewayModels(den, owner, orgId, [teammate])
  await grantGatewayModels(den, owner, orgId, [owner], ["gpt-fixture-other"])
  assert.equal((await den.setFeature(orgId, "personalAgents", true)).status, 200)
  assert.equal((await den.setFeature(orgId, "experienceModelPreferences", true)).status, 200)
  const { resolveChoices } = await import("../../src/model-preferences/catalog.js")
  const { saveRules } = await import("../../src/model-preferences/store.js")
  const models = ["gpt-fixture-other"]
  await saveRules(orgId, { experience: "agent-chat", teamIds: [], models }, await resolveChoices(orgId, models))

  const created = await asOwner("POST", "/v1/personal-agents", { name: "Notes agent", brief: "Help with notes." })
  assert.equal(created.status, 201, summary(created))
  const path = `/v1/personal-agents/${personalAgentDetailSchema.parse(created.body).agent.id}`
  assert.equal((await asOwner("PUT", `${path}/shares/${teammate.memberId}`, { role: "collaborator" })).status, 200)
  const dispatched = sent.length
  const refused = await asTeammate("POST", `${path}/standing-chat`, { clientMessageId: "strict-model", message: "Check the notes." })
  assert.equal(refused.status, 202, summary(refused))
  const turn = personalAgentChatTurnResponseSchema.parse(refused.body).turn
  assert.equal(turn.status, "failed")
  assert.equal(turn.error, "personal_agent_chat_model_no_usable_model")
  assert.equal(sent.length, dispatched)
})
