import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { harness, type Route } from "./harness.ts"

const CONNECTION = { id: "connection_1", name: "Notes", authType: "oauth", credentialMode: "per_member" }
const TOOL_PATH = `/v1/mcp-connections/${CONNECTION.id}/tools`
const POLICY_PATH = `/v1/mcp-connections/${CONNECTION.id}/tool-policy`
const PERMISSIONS = "/v1/org/tool-permissions"
const RULE_PATH = `${PERMISSIONS}/rule`
const WRITTEN_PATH = `${PERMISSIONS}/written-rules`
const ORG_RULE = {
  id: "rule_1", subject: { kind: "organization", id: null, name: "Example Org" },
  connectionId: CONNECTION.id, toolName: "create_note", rule: "block", updatedAt: "2026-12-08T00:00:00Z",
}
const TEAM_RULE = {
  ...ORG_RULE, id: "rule_2", subject: { kind: "team", id: "team_1", name: "Reviewers" }, toolName: "list_notes",
}
const MEMBER_RULE = {
  ...ORG_RULE, id: "rule_3", subject: { kind: "member", id: "member_1", name: "owner@example.com" }, toolName: "list_notes",
}
const TOOLS = [
  { name: "list_notes", title: "List notes", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
  { name: "create_note", inputSchema: { type: "object" }, annotations: { readOnlyHint: false } },
]
const POLICY = { allDisabled: false, disabledTools: [] }
const CATALOG = { tools: TOOLS, policy: POLICY, source: "catalog" }
const DISABLED = { status: 404, body: { error: "feature_disabled", feature: "toolPermissions" } }

function setUp(routes?: Route, interactive = false) {
  const cli = harness({
    env: { OPENWORK_API_KEY: "test-key" },
    interactive,
    routes: (call) => {
      const override = routes?.(call)
      if (override) return override
      if (call.method === "GET" && call.path === "/v1/org") {
        return { body: { organization: { id: "organization_1", name: "Example Org" }, deploymentCapabilities: { deployment: "cloud" }, teams: [{ id: "team_1", name: "Reviewers" }] } }
      }
      if (call.method === "GET" && call.path === "/v1/mcp-connections") return { body: { connections: [CONNECTION] } }
      if (call.method === "GET" && call.path === TOOL_PATH) return { body: { tools: TOOLS, policy: POLICY } }
      if (call.method === "GET" && call.path === PERMISSIONS) return { body: { rules: [ORG_RULE, TEAM_RULE, MEMBER_RULE], writtenRules: "" } }
      if (call.method === "PUT" && call.path === WRITTEN_PATH) {
        const body = call.body
        return { body: { rules: [], writtenRules: body && typeof body === "object" && "rules" in body ? body.rules : "" } }
      }
      if (call.method === "PUT" && [RULE_PATH, POLICY_PATH].includes(call.path)) return { body: {} }
      return undefined
    },
  })
  return {
    ...cli,
    lastJson: () => JSON.parse(cli.out.at(-1) ?? "null"),
    lastError: () => JSON.parse(cli.err.at(-1) ?? "null"),
  }
}

const everyoneBlock = { subject: { kind: "organization" }, connectionId: CONNECTION.id, toolName: "create_note", rule: "block" }

test("tools --everyone --block sends exactly the organization subject with no id", async () => {
  const cli = setUp()
  assert.equal(await cli.run("connectors", "tools", "Notes", "--everyone", "--block", "create_note"), 0)
  assert.deepEqual(cli.sent("PUT", RULE_PATH).map((call) => call.body), [everyoneBlock])
})

test("tools --everyone --reset clears only the organization rules", async () => {
  const cli = setUp()
  assert.equal(await cli.run("connectors", "tools", "Notes", "--everyone", "--reset"), 0)
  assert.deepEqual(cli.sent("PUT", RULE_PATH).map((call) => call.body), [{ ...everyoneBlock, rule: null }])
  assert.equal(cli.lastJson().cleared, 1)
})

test("tools --everyone lists the saved organization rules, not team or member rules", async () => {
  const cli = setUp(undefined, true)
  assert.equal(await cli.run("connectors", "tools", "Notes", "--everyone"), 0)
  assert.match(cli.out.at(-1) ?? "", /everyone\s+create_note\s+block/)
  assert.equal(await cli.run("connectors", "tools", "Notes", "--everyone", "--json"), 0)
  assert.deepEqual(cli.lastJson().rules, [{ subjectKind: "organization", subjectId: null, subjectName: "Example Org", toolName: "create_note", rule: "block" }])
  assert.deepEqual(cli.sent("GET", PERMISSIONS).map((call) => call.query), ["?connectionId=connection_1", "?connectionId=connection_1"])
})

test("tools requires a mutation audience and names --everyone in its usage error", async () => {
  const cli = setUp()
  assert.equal(await cli.run("connectors", "tools", "Notes", "--block", "create_note"), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.match(cli.lastError().message, /--everyone.*--teams.*--members/)
  assert.equal(cli.calls.length, 0)
})

test("tools refuses --everyone mixed with --teams, like the other audience commands", async () => {
  const cli = setUp()
  assert.equal(await cli.run("connectors", "tools", "Notes", "--everyone", "--teams", "Reviewers", "--block", "create_note"), 1)
  assert.deepEqual(cli.lastError(), { error: "usage", message: "Pass --everyone, or --teams and --members, not both." })
  assert.equal(cli.sent("PUT", RULE_PATH).length, 0)
})

test("written-rules prints the current text without trimming it", async () => {
  const writtenRules = "  Review changes before saving.\nKeep the original notes.\n"
  const cli = setUp((call) => call.method === "GET" && call.path === PERMISSIONS ? { body: { rules: [], writtenRules } } : undefined, true)
  assert.equal(await cli.run("connectors", "written-rules"), 0)
  assert.equal(cli.out.at(-1), writtenRules)
  assert.equal(await cli.run("connectors", "written-rules", "--json"), 0)
  assert.deepEqual(cli.lastJson(), { writtenRules })
  assert.deepEqual(cli.sent("GET", PERMISSIONS).map((call) => call.query), ["", ""])
})

test("written-rules --set sends the exact text", async () => {
  const cli = setUp()
  const rules = "  Review changes before saving. \n"
  assert.equal(await cli.run("connectors", "written-rules", "--set", rules), 0)
  assert.deepEqual(cli.sent("PUT", WRITTEN_PATH).map((call) => call.body), [{ rules }])
  assert.deepEqual(cli.lastJson(), { writtenRules: rules })
})

test("written-rules --file trims only a single trailing newline", async () => {
  const cli = setUp()
  const path = join(cli.configDir, "tool-rules.txt")
  writeFileSync(path, "  Review changes.  \r\n\r\n")
  assert.equal(await cli.run("connectors", "written-rules", "--file", path), 0)
  assert.deepEqual(cli.sent("PUT", WRITTEN_PATH).map((call) => call.body), [{ rules: "  Review changes.  \r\n" }])
})

test("written-rules --clear sends an empty string", async () => {
  const cli = setUp()
  assert.equal(await cli.run("connectors", "written-rules", "--clear"), 0)
  assert.deepEqual(cli.sent("PUT", WRITTEN_PATH).map((call) => call.body), [{ rules: "" }])
  assert.deepEqual(cli.lastJson(), { writtenRules: "" })
})

test("written-rules refuses competing modes and positional arguments", async () => {
  const cli = setUp()
  for (const args of [["--set", "", "--clear"], ["--file", "unused.txt", "--clear"], ["--set", "text", "--file", "unused.txt"], ["unexpected"]]) {
    assert.equal(await cli.run("connectors", "written-rules", ...args), 1)
    assert.equal(cli.lastError().error, "usage")
  }
  assert.equal(cli.calls.length, 0)
})

test("written-rules refuses 4001 characters before any request, even when --org requires a lookup", async () => {
  const cli = setUp()
  assert.equal(await cli.run("connectors", "written-rules", "--set", "x".repeat(4001), "--org", "organization_1"), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.match(cli.lastError().message, /4000 characters/)
  assert.equal(cli.calls.length, 0)
})

test("written-rules --dry-run shows the request without sending it", async () => {
  const cli = setUp()
  assert.equal(await cli.run("connectors", "written-rules", "--clear", "--dry-run"), 0)
  assert.deepEqual(cli.lastJson(), { dryRun: true, request: { method: "PUT", path: WRITTEN_PATH, body: { rules: "" } } })
  assert.equal(cli.sent("PUT", WRITTEN_PATH).length, 0)
})

test("feature_disabled on tool permissions tells the caller to ask a platform admin", async () => {
  const cli = setUp((call) => (call.path === PERMISSIONS && call.method === "GET") || call.path === WRITTEN_PATH ? DISABLED : undefined)
  for (const args of [["tools", "Notes", "--everyone"], ["written-rules"], ["written-rules", "--clear"]]) {
    assert.equal(await cli.run("connectors", ...args), 1)
    assert.equal(cli.lastError().error, "feature_disabled")
    assert.match(cli.lastError().message, /Tool rules are not turned on for this organization.*platform admin/)
  }
})

test("shared tool rules require a positive Cloud deployment, not just a reachable endpoint", async () => {
  for (const deploymentCapabilities of [{ deployment: "self_hosted" }, { version: 1 }, undefined]) {
    const cli = setUp((call) => call.path === "/v1/org" ? { body: { deploymentCapabilities } } : undefined)
    for (const args of [["tools", "Notes", "--everyone"], ["read-only", "Notes", "--teams", "Reviewers"], ["read-write", "Notes", "--teams", "Reviewers"], ["written-rules"], ["written-rules", "--clear"]]) {
      assert.equal(await cli.run("connectors", ...args), 1)
      assert.equal(cli.lastError().error, "tool_rules_unavailable")
    }
    assert.equal(cli.calls.some((call) => call.path.startsWith(PERMISSIONS)), false)
    assert.equal(await cli.run("connectors", "tools", "Notes"), 0)
  }
})

test("an unavailable tool-rule endpoint reports Cloud availability without masking authorization errors", async () => {
  for (const [status, code] of [[404, "not_found"], [403, "forbidden"]] as const) {
    const cli = setUp((call) => call.path === PERMISSIONS ? { status, body: { error: code } } : undefined)
    assert.equal(await cli.run("connectors", "written-rules"), 1)
    assert.equal(cli.lastError().error, code)
    assert.equal(cli.lastError().message.includes("OpenWork Cloud"), status === 404)
  }
})

test("tools asks for the sample catalog and shows its tools and source without live input schemas", async () => {
  const cli = setUp((call) => call.path === TOOL_PATH && call.query === "?fallback=catalog" ? { body: CATALOG } : undefined, true)
  assert.equal(await cli.run("connectors", "tools", "Notes", "--json"), 0)
  assert.deepEqual(cli.lastJson(), {
    id: CONNECTION.id,
    name: CONNECTION.name,
    tools: [{ name: "list_notes", readOnly: true, enabled: true }, { name: "create_note", readOnly: false, enabled: true }],
    source: "catalog",
  })
  assert.equal(await cli.run("connectors", "tools", "Notes"), 0)
  assert.match(cli.out.at(-1) ?? "", /list_notes/)
  assert.match(cli.out.at(-1) ?? "", /sample catalog because this account has not connected the connector yet/)
  assert.deepEqual(cli.sent("GET", TOOL_PATH).map((call) => call.query), ["?fallback=catalog", "?fallback=catalog"])
  assert.equal(cli.sent("GET", PERMISSIONS).length, 0)
})

test("read-only blocks catalog writers and warns about unlisted tools", async () => {
  const cli = setUp((call) => call.path === TOOL_PATH && call.query === "?fallback=catalog" ? { body: CATALOG } : undefined, true)
  assert.equal(await cli.run("connectors", "read-only", "Notes", "--teams", "Reviewers"), 0)
  assert.deepEqual(cli.sent("PUT", RULE_PATH).map((call) => call.body), [{ ...everyoneBlock, subject: { kind: "team", id: "team_1" } }])
  assert.match(cli.out.at(-1) ?? "", /Tools the sample catalog does not list are not covered until someone connects/)
  assert.equal(await cli.run("connectors", "read-only", "Notes", "--json"), 0)
  assert.deepEqual(cli.sent("PUT", POLICY_PATH).map((call) => call.body), [{ allDisabled: false, disabledTools: ["create_note"] }])
  assert.deepEqual(cli.lastJson(), { id: CONNECTION.id, name: CONNECTION.name, readOnly: true, allowed: ["list_notes"], turnedOff: ["create_note"], source: "catalog" })
})

test("read-write clears the connector-wide policy without listing tools, so it works on a connector that cannot list them", async () => {
  const cli = setUp((call) => call.path === TOOL_PATH ? { status: 409, body: { error: "connection_not_ready" } } : undefined)
  assert.equal(await cli.run("connectors", "read-write", "Notes"), 0)
  assert.equal(cli.sent("GET", TOOL_PATH).length, 0)
  assert.deepEqual(cli.sent("PUT", POLICY_PATH).map((call) => call.body), [{ allDisabled: false, disabledTools: [] }])
  assert.deepEqual(cli.lastJson(), { id: CONNECTION.id, name: CONNECTION.name, readOnly: false })
})

test("read-only on a catalog list keeps tools that were already off and that the catalog does not list", async () => {
  const cli = setUp((call) => call.path === TOOL_PATH
    ? { body: { ...CATALOG, policy: { allDisabled: false, disabledTools: ["tool_the_catalog_does_not_list", "create_note"] } } } : undefined)
  assert.equal(await cli.run("connectors", "read-only", "Notes"), 0)
  const [sent] = cli.sent("PUT", POLICY_PATH).map((call) => call.body)
  assert.deepEqual(sent, { allDisabled: false, disabledTools: ["tool_the_catalog_does_not_list", "create_note"] })
})

test("a tool marked both read-only and destructive counts as one that can change something", async () => {
  const cli = setUp((call) => call.path === TOOL_PATH ? { body: { tools: [
    { name: "list_notes", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
    { name: "purge_notes", inputSchema: { type: "object" }, annotations: { readOnlyHint: true, destructiveHint: true } },
  ], policy: { allDisabled: false, disabledTools: [] } } } : undefined)
  assert.equal(await cli.run("connectors", "read-only", "Notes"), 0)
  assert.deepEqual(cli.sent("PUT", POLICY_PATH).map((call) => call.body), [{ allDisabled: false, disabledTools: ["purge_notes"] }])
})

test("connection_not_ready tells the caller to connect the connector first", async () => {
  const cli = setUp((call) => call.path === TOOL_PATH ? { status: 409, body: { error: "connection_not_ready" } } : undefined)
  for (const verb of ["tools", "read-only"]) {
    assert.equal(await cli.run("connectors", verb, "Notes"), 1)
    assert.deepEqual(cli.lastError(), { error: "connection_not_ready", message: "Notes cannot list its tools yet. Connect it in OpenWork first. Then run this again." })
  }
  assert.equal(cli.sent("PUT", POLICY_PATH).length, 0)
})

test("connection_not_ready repeats the reason the API gave, such as a connection waiting for an admin's review", async () => {
  const cli = setUp((call) => call.path === TOOL_PATH
    ? { status: 409, body: { error: "connection_not_ready", message: "An admin must review this connection before it can be used." } } : undefined)
  assert.equal(await cli.run("connectors", "tools", "Notes"), 1)
  assert.equal(cli.lastError().message, "Notes cannot list its tools yet. An admin must review this connection before it can be used. Then run this again.")
})

test("tools accepts older responses without source, and keeps live source when provided", async () => {
  const older = setUp()
  assert.equal(await older.run("connectors", "tools", "Notes"), 0)
  assert.deepEqual(older.lastJson(), {
    id: CONNECTION.id,
    name: CONNECTION.name,
    tools: [{ name: "list_notes", readOnly: true, enabled: true }, { name: "create_note", readOnly: false, enabled: true }],
  })
  const live = setUp((call) => call.path === TOOL_PATH ? { body: { tools: TOOLS, policy: POLICY, source: "live" } } : undefined)
  assert.equal(await live.run("connectors", "tools", "Notes"), 0)
  assert.equal(live.lastJson().source, "live")
})
