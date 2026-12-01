import assert from "node:assert/strict"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { DETAILS, harness, type Reply, type Route } from "./harness.ts"

const TEAM = { id: "team_1", name: "Support", memberIds: ["member_2"] }
const ORG_WITH_TEAM = { ...DETAILS, teams: [TEAM] }
const TRACKER = {
  connectionId: "cob_tracker", title: "Request tracker", description: "Open requests by team.", pluginId: "plg_tracker", pluginName: "Request tracker",
  isOwner: true, canDelete: true, resourceUri: "ui://openwork/apps/cob_tracker/revisions/cov_1/index.html",
}
const BOARD = { ...TRACKER, connectionId: "cob_board", title: "Renewals board", description: null, pluginId: "plg_sales", pluginName: "Sales", isOwner: false, resourceUri: "ui://openwork/apps/cob_board/revisions/cov_7/index.html" }
const ACCESS = "/v1/plugins/plg_tracker/access"
const TEAM_GRANT = { id: "pag_team", orgMembershipId: null, teamId: "team_1", orgWide: false, role: "viewer", removedAt: null }
const OLD_GRANT = { id: "pag_old", orgMembershipId: "member_2", teamId: null, orgWide: false, role: "viewer", removedAt: "2026-11-01T00:00:00.000Z" }
const WORKFLOW = { pluginId: "plg_tracker", configObjectId: "cob_flow", configObjectVersionId: "cov_flow", title: "Open requests", description: "", inputSchema: {} }
const SUMMARY = { appId: "cob_tracker", pluginId: "plg_tracker", revisionId: "cov_2", title: "Request tracker", description: null, textFallback: "Request tracker", tools: [] }
const SOURCE = "export default function Artifact() { return <main>Open requests</main> }\n"

function source(files: Record<string, string> = { "tracker.tsx": SOURCE }): string {
  const folder = mkdtempSync(join(tmpdir(), "openwork-cli-artifact-"))
  for (const [name, contents] of Object.entries(files)) writeFileSync(join(folder, name), contents)
  return join(folder, Object.keys(files)[0] ?? "tracker.tsx")
}

function setUp(routes: Route, options: { interactive?: boolean; confirm?: boolean; apps?: unknown[]; grants?: unknown[]; workflows?: unknown[] } = {}) {
  const defaults = (call: { method: string; path: string }): Reply | undefined => {
    if (call.method !== "GET") return undefined
    if (call.path === "/v1/org") return { body: ORG_WITH_TEAM }
    if (call.path === "/v1/mcp-apps") return { body: { apps: options.apps ?? [TRACKER, BOARD] } }
    if (call.path === ACCESS) return { body: { items: options.grants ?? [TEAM_GRANT, OLD_GRANT], nextCursor: null } }
    if (call.path === "/v1/plugins/plg_sales/access") return { status: 403, body: { error: "forbidden", message: "Missing manager access." } }
    if (call.path === "/v1/workflows") return { body: { items: options.workflows ?? [WORKFLOW] } }
    return undefined
  }
  const cli = harness({ interactive: options.interactive, confirm: options.confirm, env: { OPENWORK_API_KEY: "den_key" }, routes: (call) => routes(call) ?? defaults(call) })
  const writes = () => cli.calls.filter((call) => call.method !== "GET")
  return { ...cli, writes, lastJson: () => JSON.parse(cli.out.at(-1) ?? "null"), lastError: () => JSON.parse(cli.err.at(-1) ?? "null") }
}

test("artifacts list shows who each artifact is shared with, and says so when only managers can see that", async () => {
  const cli = setUp(() => undefined, { interactive: true })
  assert.equal(await cli.run("artifacts", "list"), 0)
  assert.match(cli.out.at(-1) ?? "", /^ID\s+NAME\s+PLUGIN\s+YOURS\s+SHARED WITH\ncob_tracker\s+Request tracker\s+Request tracker\s+yes\s+team Support\ncob_board\s+Renewals board\s+Sales\s+no\s+only its managers can see this$/)

  const empty = setUp(() => undefined, { interactive: true, apps: [] })
  assert.equal(await empty.run("artifacts", "list"), 0)
  assert.equal(empty.out.at(-1), "No artifacts you can open. Build one in chat, or deploy one with `openwork artifacts deploy <file> --name <name>`.")
  assert.equal(empty.calls.some((call) => call.path.endsWith("/access")), false)
})

test("artifacts show finds an artifact by name or id and lists the Workflows in its Plugin", async () => {
  const cli = setUp(() => undefined, { interactive: true })
  assert.equal(await cli.run("artifacts", "show", "request TRACKER"), 0)
  assert.equal(cli.out.at(-1), [
    "Request tracker (cob_tracker)",
    "Open requests by team.",
    "Plugin: Request tracker (plg_tracker)",
    "Revision: cov_1",
    "Yours: yes",
    "Shared with: team Support",
    "Workflows in its Plugin: Open requests (cob_flow)",
  ].join("\n"))
  assert.equal(await cli.run("artifacts", "show", "cob_board", "--json"), 0)
  assert.deepEqual([cli.lastJson().artifact.revisionId, cli.lastJson().sharedWith, cli.lastJson().workflows], ["cov_7", null, []])
  assert.equal(await cli.run("artifacts", "show", "Payroll"), 1)
  assert.equal(cli.err.at(-1), "Error: No artifact with the id or name \"Payroll\" that you can open. Run `openwork artifacts list`.")
})

test("artifacts deploy publishes a new artifact with its styles and says what it cannot do", async () => {
  const cli = setUp((call) => call.method === "POST" && call.path === "/v1/mcp-apps" ? { body: { ...SUMMARY, appId: "cob_new", pluginId: "plg_new", title: "Leave planner" } } : undefined, { interactive: true })
  assert.equal(await cli.run("artifacts", "deploy", source({ "planner.tsx": SOURCE, "planner.css": "main { color: teal }" }), "--name", "Leave planner"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/mcp-apps")[0]?.body, { title: "Leave planner", textFallback: "Leave planner", reactSource: SOURCE, cssSource: "main { color: teal }" })
  assert.equal(cli.out.at(-1), [
    "Published Leave planner (cob_new) in a new private Plugin. Only you can open it. Share it with `openwork artifacts grant cob_new --teams <ids-or-names>`.",
    "It has no tools and no saved data; build an artifact in chat to give it either. An artifact is a React view that runs in a sandboxed frame: it cannot listen on a port, run timers on a server, or fetch from the network.",
  ].join("\n"))
})

test("artifacts deploy replaces the artifact with that name at the revision it read, after asking", async () => {
  const routes: Route = (call) => call.method === "PUT" ? { body: SUMMARY } : undefined
  const unattended = setUp(routes)
  const path = source()
  assert.equal(await unattended.run("artifacts", "deploy", path, "--name", "Request tracker"), 1)
  assert.equal(unattended.lastError().error, "confirmation_required")
  assert.equal(unattended.writes().length, 0)

  const cli = setUp(routes, { interactive: true, confirm: true })
  assert.equal(await cli.run("artifacts", "deploy", path, "--name", "Request tracker"), 0)
  assert.deepEqual(cli.sent("PUT", "/v1/mcp-apps/cob_tracker")[0]?.body, { title: "Request tracker", textFallback: "Request tracker", reactSource: SOURCE, expectedRevisionId: "cov_1" })
  assert.equal(cli.sent("POST", "/v1/mcp-apps").length, 0)
  assert.equal(cli.out.at(-1), "Replaced the source of Request tracker (cob_tracker). It keeps its tools, saved data and sharing.")

  assert.equal(await unattended.run("artifacts", "deploy", path, "--name", "Request tracker", "--force"), 0)
  assert.deepEqual(unattended.lastJson().result, "replaced")
})

test("artifacts deploy --dry-run sends nothing and does not print the source", async () => {
  const cli = setUp(() => undefined)
  const path = source()
  assert.equal(await cli.run("artifacts", "deploy", path, "--name", "Leave planner", "--dry-run"), 0)
  assert.deepEqual(cli.lastJson(), { dryRun: true, request: { method: "POST", path: "/v1/mcp-apps", title: "Leave planner", sourceBytes: SOURCE.length, stylesBytes: 0 } })
  assert.equal(await cli.run("artifacts", "deploy", path, "--name", "Request tracker", "--dry-run"), 0)
  assert.deepEqual(cli.lastJson().request, { method: "PUT", path: "/v1/mcp-apps/cob_tracker", title: "Request tracker", sourceBytes: SOURCE.length, stylesBytes: 0, expectedRevisionId: "cov_1" })
  assert.equal(cli.writes().length, 0)
})

test("artifacts deploy refuses --storage, a missing name or file, and passes on what the server refused", async () => {
  let reply: Reply = { status: 404, body: { error: "feature_disabled", feature: "artifactsCli", message: "Deploying artifacts from the command line is not turned on for this organization." } }
  const cli = setUp((call) => call.method === "POST" ? reply : undefined)
  const path = source()
  for (const kind of ["sqlite", "collections"]) {
    assert.equal(await cli.run("artifacts", "deploy", path, "--name", "Leave planner", "--storage", kind), 1)
    assert.equal(cli.lastError().error, "not_supported")
    assert.match(cli.lastError().message, /no SQLite or other database .* typed collections, .* artifactStorage feature/)
  }
  assert.equal(await cli.run("artifacts", "deploy", path), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.equal(await cli.run("artifacts", "deploy", "/nonexistent/tracker.tsx", "--name", "Leave planner"), 1)
  assert.equal(cli.lastError().error, "file_not_found")
  assert.equal(await cli.run("artifacts", "deploy", source({ "empty.tsx": "  \n" }), "--name", "Leave planner"), 1)
  assert.equal(cli.lastError().error, "invalid_artifact")
  assert.equal(cli.calls.length, 0)

  assert.equal(await cli.run("artifacts", "deploy", path, "--name", "Leave planner"), 1)
  assert.deepEqual([cli.lastError().error, cli.lastError().message], ["feature_disabled", "Deploying artifacts from the command line is not turned on for this organization."])
  reply = { status: 422, body: { error: "mcp_app_compile_failed", message: "The source did not compile: Unexpected token." } }
  assert.equal(await cli.run("artifacts", "deploy", path, "--name", "Leave planner"), 1)
  assert.equal(cli.lastError().error, "mcp_app_compile_failed")

  const twins = setUp(() => undefined, { apps: [TRACKER, { ...BOARD, title: "Request tracker" }] })
  assert.equal(await twins.run("artifacts", "deploy", path, "--name", "Request tracker", "--force"), 1)
  assert.equal(twins.lastError().error, "ambiguous_artifact")
  assert.equal(twins.writes().length, 0)
})

test("artifacts call runs the one Workflow in the artifact's Plugin with the input file", async () => {
  const cli = setUp((call) => call.method === "POST" ? { body: { status: "succeeded", value: { open: 4 }, markdown: "4 open requests.", receiptId: "rcp_1" } } : undefined, { interactive: true })
  const input = source({ "input.json": JSON.stringify({ team: "Support" }) })
  assert.equal(await cli.run("artifacts", "call", "Request tracker", "--input", input), 0)
  assert.deepEqual(cli.sent("POST", "/v1/workflows/cob_flow/run")[0]?.body, { pluginId: "plg_tracker", configObjectVersionId: "cov_flow", input: { team: "Support" }, mode: "adhoc" })
  assert.equal(cli.out.at(-1), "Ran the Workflow Open requests as you.\n4 open requests.")

  assert.equal(await cli.run("artifacts", "call", "Request tracker", "--dry-run", "--json"), 0)
  assert.deepEqual(cli.lastJson().request, { method: "POST", path: "/v1/workflows/cob_flow/run", body: { pluginId: "plg_tracker", configObjectVersionId: "cov_flow", input: {}, mode: "adhoc" } })
  assert.equal(cli.writes().length, 1)
})

test("artifacts call stops when there is no Workflow, several, a bad input file, or the run fails", async () => {
  const second = { ...WORKFLOW, configObjectId: "cob_close", configObjectVersionId: "cov_close", title: "Close request" }
  const cli = setUp((call) => call.method === "POST" ? { status: 400, body: { error: "workflow_failed", message: "The Workflow stopped: no team named Support." } } : undefined, { workflows: [WORKFLOW, second] })
  assert.equal(await cli.run("artifacts", "call", "Request tracker"), 1)
  assert.equal(cli.lastError().error, "ambiguous_workflow")
  assert.match(cli.lastError().message, /holds 2 Workflows\. Pick one with --workflow <id-or-name>:\n {2}cob_flow {2}Open requests\n {2}cob_close {2}Close request$/)
  assert.equal(await cli.run("artifacts", "call", "Request tracker", "--workflow", "Archive"), 1)
  assert.equal(cli.lastError().error, "unknown_workflow")
  assert.equal(await cli.run("artifacts", "call", "Renewals board"), 1)
  assert.equal(cli.lastError().error, "no_workflow")
  assert.equal(await cli.run("artifacts", "call", "Request tracker", "--input", source({ "input.json": "{ nope" })), 1)
  assert.equal(cli.lastError().error, "invalid_input")
  assert.equal(await cli.run("artifacts", "call", "Request tracker", "--input", "/nonexistent/input.json"), 1)
  assert.equal(cli.lastError().error, "file_not_found")
  assert.equal(cli.writes().length, 0)

  assert.equal(await cli.run("artifacts", "call", "Request tracker", "--workflow", "close request"), 1)
  assert.equal(cli.sent("POST", "/v1/workflows/cob_close/run").length, 1)
  assert.deepEqual([cli.lastError().error, cli.lastError().message], ["workflow_failed", "The Workflow stopped: no team named Support."])
})

test("artifacts grant shares the Plugin as viewer with whoever does not have it yet", async () => {
  const cli = setUp((call) => call.method === "POST" ? { status: 201, body: { ok: true, item: {} } } : undefined, { interactive: true })
  assert.equal(await cli.run("artifacts", "grant", "Request tracker", "--teams", "Support", "--members", "sam@acme.test"), 0)
  assert.deepEqual(cli.sent("POST", ACCESS).map((call) => call.body), [{ orgMembershipId: "member_2", role: "viewer" }])
  assert.equal(cli.out.at(-1), [
    "team Support could already open Request tracker. Nothing changed.",
    "sam@acme.test can now open Request tracker.",
    "Access is given on the artifact's Plugin, so it covers everything else in that Plugin too. They can open the artifact, not replace its source.",
  ].join("\n"))

  assert.equal(await cli.run("artifacts", "grant", "Request tracker", "--everyone"), 0)
  assert.deepEqual(cli.sent("POST", ACCESS).at(-1)?.body, { orgWide: true, role: "viewer" })
})

test("artifacts grant needs an audience, sends nothing on --dry-run, and passes on a refusal", async () => {
  const cli = setUp((call) => call.method === "POST" ? { status: 403, body: { error: "forbidden", message: "Only owners and admins can share with the whole organization." } } : undefined)
  assert.equal(await cli.run("artifacts", "grant", "Request tracker"), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.equal(await cli.run("artifacts", "grant", "Request tracker", "--everyone", "--dry-run"), 0)
  assert.deepEqual(cli.lastJson(), { dryRun: true, requests: [{ method: "POST", path: ACCESS, body: { orgWide: true, role: "viewer" } }] })
  assert.equal(cli.writes().length, 0)
  assert.equal(await cli.run("artifacts", "grant", "Request tracker", "--everyone"), 1)
  assert.equal(cli.lastError().message, "Only owners and admins can share with the whole organization.")
  assert.equal(await cli.run("artifacts", "grant", "Renewals board", "--everyone"), 1)
  assert.equal(cli.lastError().error, "forbidden")
})

test("artifacts revoke asks first, removes only grants that are still active, and stops when no one is at the terminal", async () => {
  const routes: Route = (call) => call.method === "DELETE" ? { status: 204 } : undefined
  const unattended = setUp(routes)
  assert.equal(await unattended.run("artifacts", "revoke", "Request tracker", "--teams", "Support"), 1)
  assert.equal(unattended.lastError().error, "confirmation_required")
  assert.equal(await unattended.run("artifacts", "revoke", "Request tracker", "--teams", "Support", "--dry-run"), 0)
  assert.deepEqual(unattended.lastJson().requests, [{ method: "DELETE", path: `${ACCESS}/pag_team` }])
  assert.equal(unattended.writes().length, 0)

  const cli = setUp(routes, { interactive: true, confirm: true })
  assert.equal(await cli.run("artifacts", "revoke", "Request tracker", "--teams", "Support", "--members", "sam@acme.test"), 0)
  assert.deepEqual(cli.writes().map((call) => [call.method, call.path]), [["DELETE", `${ACCESS}/pag_team`]])
  assert.equal(cli.out.at(-1), [
    "team Support can no longer open Request tracker through this grant.",
    "sam@acme.test was not given Request tracker directly. Nothing changed.",
  ].join("\n"))

  const declined = setUp(routes, { interactive: true, confirm: false })
  assert.equal(await declined.run("artifacts", "revoke", "Request tracker", "--teams", "Support"), 1)
  assert.equal(declined.writes().length, 0)
})

test("artifacts commands refuse options they do not take", async () => {
  const cli = setUp(() => undefined)
  assert.equal(await cli.run("artifacts", "list", "--storage", "sqlite"), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.equal(await cli.run("artifacts", "call", "Request tracker", "--name", "Other"), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.equal(cli.calls.length, 0)
})
