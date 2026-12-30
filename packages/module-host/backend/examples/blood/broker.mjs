import { createRequire } from "node:module"
import { serveModuleTools } from "../../../../../apps/server/src/module-tool-mcp.ts"
import { reviewInstallation, installBackend } from "../../install.mjs"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import assert from "node:assert/strict"
import { connect, createHost, listen } from "../../../index.mjs"
import { reviewDescriptor, describeBackend, actionFor } from "../../contract.mjs"
import { generateClient } from "../../generate.mjs"
import { runFixture } from "./fixture.mjs"
import approved from "./dist/descriptor.json" with { type: "json" }
import policy from "./test-policy.json" with { type: "json" }

await runFixture(false, async ({ remote }) => {
  await using cleanup = new AsyncDisposableStack()
  const tmp = await mkdtemp(join(tmpdir(), "blood-broker-"))
  cleanup.defer(() => rm(tmp, { recursive: true, force: true }))
  const { descriptor, digest, tools } = await describeBackend(remote)
  assert.equal(digest, reviewDescriptor(approved).digest)
  const { id } = descriptor
  const host = createHost()
  cleanup.defer(host.close)
  const org = "local",
    app = "notebook",
    member = "tester",
    agent = "assistant"
  const selected = tools.map((name) => actionFor(id, name))
  const calls = []
  const record = {
    describe: remote.describe,
    async invoke(req, options) {
      calls.push([req.name, req.actor.kind])
      return remote.invoke(req, options)
    },
  }
  // Offline synthetic identities only. Bind the descriptor to the selected installation.
  const plan = reviewInstallation(approved, policy)
  let enabled = true
  const installed = await installBackend(host, plan, plan.digest, {
    backends: { blood: record },
    enabled: (actor) => enabled && actor.organizationId === org && actor.installationId === app,
    authorize: ({ actor }) => actor.memberId === member,
    resources: {
      "local-test": ({ actor, permission }) => actor.kind === "person" || permission === "storage.read",
    },
  })
  cleanup.defer(installed.uninstall)
  host.configure(org, { permitted: installed.actions })
  host.install(org, app, { allowed: installed.actions })
  host.account(org, member, { kind: "person", member, allowed: installed.actions })
  host.account(org, agent, { kind: "agent", member, allowed: installed.agentActions })
  const token = host.issue({ org, app, actor: member, actions: installed.actions })
  const grant = host.issue({ org, app, actor: agent, actions: installed.agentActions })
  const endpoint = await listen(host)
  cleanup.defer(endpoint.close)
  const person = connect(endpoint.origin, token)
  const chat = connect(endpoint.origin, grant)
  cleanup.defer(person.close)
  cleanup.defer(chat.close)
  assert.deepEqual((await chat.discover()).operations.map((op) => op.action).sort(), selected.sort())
  const file = join(tmp, "client.mts")
  await writeFile(file, generateClient(descriptor))
  const { createClient } = await import(pathToFileURL(file).href)
  const user = createClient(person)
  const reader = createClient(chat)
  const meeting = {
    id: "test",
    date: "Today",
    title: "Violet test",
    notes: "Green",
    people: [],
    summary: "",
    lines: [],
    duration: "",
    folder: "Demo",
    star: false,
    done: [],
  }
  await user.saveMeeting({ meeting, revision: 0 })
  const hit = (await reader.searchMeetings({ query: "Violet" })).matches[0]
  assert.equal(hit.id, meeting.id)
  await user.saveMeeting({ meeting: { ...meeting, notes: "Changed to red" }, revision: 1 })
  assert.match((await reader.getMeeting({ id: hit.id })).text, /Changed to red/)
  await assert.rejects(reader.saveMeeting({ meeting, revision: 2 }), { status: 403 })
  assert.deepEqual(calls, [
    ["saveMeeting", "person"],
    ["searchMeetings", "agent"],
    ["saveMeeting", "person"],
    ["getMeeting", "agent"],
  ])
  const require = createRequire(new URL("../../../../../apps/server/package.json", import.meta.url))
  const { Client } = require("@modelcontextprotocol/sdk/client/index.js")
  const { StreamableHTTPClientTransport } = require("@modelcontextprotocol/sdk/client/streamableHttp.js")
  const relay = await serveModuleTools({
    client: chat,
    identity: (await chat.discover()).identity,
    grants: installed.grants,
  })
  cleanup.defer(relay.close)
  const mcp = new Client({ name: "blood-test", version: "1" })
  cleanup.defer(() => mcp.close())
  await mcp.connect(
    new StreamableHTTPClientTransport(new URL(relay.origin + "/mcp"), {
      requestInit: { headers: { Authorization: "Bearer " + relay.token } },
    }),
  )
  assert.deepEqual((await mcp.listTools()).tools.map((t) => t.name).sort(), [
    "meetings_getMeeting",
    "meetings_searchMeetings",
  ])
  const tool = async (name, args) =>
    JSON.parse((await mcp.callTool({ name: "meetings_" + name, arguments: args })).content[0].text)
  const mcpReader = {
    searchMeetings: (args) => tool("searchMeetings", args),
    getMeeting: (args) => tool("getMeeting", args),
  }
  const found = await mcpReader.searchMeetings({ query: "Violet" })
  assert.equal(found.matches[0].id, meeting.id)
  assert.match((await mcpReader.getMeeting({ id: found.matches[0].id })).text, /Changed to red/)
  await assert.rejects(tool("saveMeeting", { meeting, revision: 2 }))
  console.log("PASS reviewed backend, OpenWork MCP discovery, current note read and denied save")
  const again = () => reader.getMeeting({ id: meeting.id }, { request: "same-read-id" })
  assert.equal((await again()).revision, 2)
  await user.saveMeeting({ meeting: { ...meeting, notes: "New edit" }, revision: 2 })
  assert.equal((await again()).revision, 3)
  assert.match((await mcpReader.getMeeting({ id: meeting.id })).text, /New edit/)
  console.log("PASS repeated request ID reads latest saved revision")
  enabled = false
  await assert.rejects(reader.getMeeting({ id: meeting.id }))
  enabled = true
  host.revoke(grant)
  await assert.rejects(mcpReader.getMeeting({ id: meeting.id }))
  await assert.rejects(reader.getMeeting({ id: hit.id }), { status: 401 })
  console.log("PASS generated clients and broker, agent discovery, scoped read, denied write, revocation")
})
