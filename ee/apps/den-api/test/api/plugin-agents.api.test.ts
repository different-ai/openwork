import assert from "node:assert/strict"
import { after, test } from "node:test"
import { bootDen, field, list, summary, text } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "self_hosted" } })
after(() => den.close())

test("plugin and individual Markdown uploads project frontmatter, not YAML or separators", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Plugin owner"), "Writing")
  const post = den.as(owner, orgId)
  const source = "---\r\nname: writer\r\ntitle: 'Lead writer'\r\ndescription: >-\r\n  Writes\r\n  a draft\r\n---\r\nWrite a draft."
  const created = await post("POST", "/v1/plugins", { name: "Writing team", components: [
    { type: "agent", input: { rawSourceText: source } },
    { type: "command", input: { rawSourceText: "---\nmode: command\n---\n***\n# Outline\n___\nCompose an outline" } },
  ] })
  assert.equal(created.status, 201, summary(created))
  const id = text(field(created.body, "item", "id"), "plugin")
  const contents = await post("GET", `/v1/plugins/${id}/config-objects`)
  const items = list(field(contents.body, "items")).map(item => item.configObject ?? item)
  assert.deepEqual(items.map(item => [field(item, "title"), field(item, "description")]).sort(), [["Lead writer", "Writes a draft"], ["Outline", "Compose an outline"]])
  for (const type of ["command", "agent"]) {
    const result = await post("POST", "/v1/config-objects", { type, sourceMode: "cloud", input: { rawSourceText: source,
      ...(type === "command" ? { metadata: { title: "Override", description: "Explicit" } } : {}),
    } })
    assert.equal(result.status, 201, summary(result))
    assert.equal(field(result.body, "item", "title"), type === "command" ? "Override" : "Lead writer")
    assert.equal(field(result.body, "item", "description"), type === "command" ? "Explicit" : "Writes a draft")
  }
})

test("only granted members get the agent team, without policy overrides; revocation removes it", async () => {
  const { owner, orgId } = await den.createOrg(await den.signUp("Team owner"), "Editors")
  const reader = await den.newMember(owner, orgId, "Editor")
  const post = den.as(owner, orgId)
  const created = await post("POST", "/v1/plugins", { name: "Editorial", components: ["primary", "subagent"].map(mode => ({
    type: "agent", input: {
      rawSourceText: `---\nname: ${mode}-writer\nmode: ${mode}\npermissions: allow\ntools: all\n---\nDraft ${mode}.`,
      ...(mode === "primary" ? { metadata: { title: "---", description: "name: primary-writer" } } : {}),
    },
  })) })
  assert.equal(created.status, 201, summary(created))
  const id = text(field(created.body, "item", "id"), "plugin")
  const token = await den.mintMcpToken(reader, orgId)
  const resource = async () => {
    const response = await den.request(token, "POST", "/mcp/agent", {
      headers: { accept: "application/json, text/event-stream" },
      body: { jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: "agent://index.json" } },
    })
    const line = response.text.split("\n").find(entry => entry.startsWith("data:"))
    return line ? JSON.parse(line.slice(5)) : response.body
  }
  const read = async () => {
    const first = list(field(await resource(), "result", "contents"))[0]
    return list(field(JSON.parse(text(first?.text, "index")), "agents"))
  }
  assert.ok(field(await resource(), "error"))
  assert.equal((await den.setFeature(orgId, "pluginAgents", true)).status, 200)
  assert.deepEqual(await read(), [])
  const grant = await post("POST", `/v1/plugins/${id}/access`, { orgMembershipId: reader.memberId, role: "viewer" })
  assert.equal(grant.status, 201, summary(grant))
  const agents = await read()
  assert.deepEqual(agents.map(a => a.mode).sort(), ["primary", "subagent"])
  const resolved = await den.as(reader, orgId)("GET", `/v1/plugins/${id}/resolved`)
  assert.equal(resolved.status, 200, summary(resolved))
  assert.match(resolved.text, /"title":"primary-writer"/)
  for (const item of agents) {
    assert.equal(item.name, `${item.mode}-writer`)
    assert.equal(item.instructions, `Draft ${item.mode}.`)
    assert.equal(item.permissions, undefined)
    assert.equal(item.tools, undefined)
  }
  const grantId = text(field(grant.body, "item", "id"), "grant")
  const revoked = await post("DELETE", `/v1/plugins/${id}/access/${grantId}`)
  assert.ok(revoked.status < 300, summary(revoked))
  assert.deepEqual(await read(), [])
})
