import assert from "node:assert/strict"
import test from "node:test"
import { harness, type Route } from "./harness.ts"

const AGENT = {
  agent: { id: "pga_01m8swr249enxrggteg4s0cpvx", name: "Harness Maintainer", state: "active", pausedAt: null },
  revision: { brief: "Fix recurring harness bugs.", toolPolicy: { connections: {}, tools: {} } },
  role: "owner",
  owner: { memberId: "member_1", name: "Dana Reyes" },
  routines: [],
  spend: { monthMicros: 0, budgetMicros: null, overBudget: false },
}

const PENDING_APPROVAL = {
  id: "ccpa_01m8sync000000000000000001",
  taskId: "cct_01m8sync000000000000000001",
  agentId: AGENT.agent.id,
  agentName: AGENT.agent.name,
  status: "pending",
  repositoryFullName: "acme/platform",
  branch: "fix/read-validation",
  baseBranch: "main",
  headSha: null,
  title: "Fix parallel read output validation",
  files: [
    { path: "src/read.ts", change: "modified" },
    { path: "test/read.test.ts", change: "added" },
  ],
  fileCount: 2,
  tests: { status: "passed", command: "pnpm test", summary: "14 passed" },
  requestedAt: "2026-12-01T17:30:00.000Z",
  expiresAt: "2026-12-02T17:30:00.000Z",
  decidedAt: null,
  pullRequest: null,
}

const PUSHED_APPROVAL = {
  ...PENDING_APPROVAL,
  status: "pushed",
  headSha: "a".repeat(40),
  decidedAt: "2026-12-01T19:45:00.000Z",
  pullRequest: {
    number: 412,
    url: "https://github.com/acme/platform/pull/412",
    state: "open",
  },
}

function setUp(routes: Route = () => undefined, options: { interactive?: boolean } = {}) {
  const base: Route = (call) => routes(call) ?? (
    call.method === "GET" && call.path === "/v1/personal-agents" ? { body: { items: [AGENT] } }
      : call.method === "GET" && call.path === "/v1/cloud-coding/approvals" ? { body: { approvals: [PENDING_APPROVAL] } }
        : call.method === "GET" && call.path === `/v1/cloud-coding/approvals/${PENDING_APPROVAL.id}` ? { body: PENDING_APPROVAL }
          : undefined
  )
  const cli = harness({ interactive: options.interactive, env: { OPENWORK_API_KEY: "den_key" }, routes: base })
  return { ...cli, lastJson: () => JSON.parse(cli.out.at(-1) ?? "null") }
}

test("approvals list filters by --pending and --agent name", async () => {
  const cli = setUp(undefined, { interactive: true })
  assert.equal(await cli.run("approvals", "list", "--pending", "--agent", "Harness Maintainer"), 0)
  const req = cli.sent("GET", "/v1/cloud-coding/approvals")[0]
  const query = new URLSearchParams(req?.query ?? "")
  assert.equal(query.get("status"), "pending")
  assert.equal(query.get("agentId"), AGENT.agent.id)
  assert.match(cli.out.at(-1) ?? "", /Harness Maintainer/)
  assert.match(cli.out.at(-1) ?? "", /acme\/platform/)
})

test("approvals get displays files, tests, and agent metadata", async () => {
  const cli = setUp(undefined, { interactive: true })
  assert.equal(await cli.run("approvals", "get", PENDING_APPROVAL.id), 0)
  const out = cli.out.at(-1) ?? ""
  assert.match(out, /Fix parallel read output validation/)
  assert.match(out, /Agent: Harness Maintainer/)
  assert.match(out, /src\/read\.ts/)
})

test("approvals allow posts allow_once and prints opened PR URL when pushed synchronously", async () => {
  const cli = setUp((call) => {
    if (call.method === "POST" && call.path === `/v1/cloud-coding/approvals/${PENDING_APPROVAL.id}/decision`) {
      return { body: PUSHED_APPROVAL }
    }
    return undefined
  }, { interactive: true })

  assert.equal(await cli.run("approvals", "allow", PENDING_APPROVAL.id, "--dry-run"), 0)
  assert.equal(cli.sent("POST", `/v1/cloud-coding/approvals/${PENDING_APPROVAL.id}/decision`).length, 0)

  assert.equal(await cli.run("approvals", "allow", PENDING_APPROVAL.id), 0)
  const req = cli.sent("POST", `/v1/cloud-coding/approvals/${PENDING_APPROVAL.id}/decision`)[0]
  assert.deepEqual(req?.body, { decision: "allow_once" })
  assert.match(cli.out.at(-1) ?? "", /opened pull request #412: https:\/\/github\.com\/acme\/platform\/pull\/412/)
})

test("approvals deny posts deny decision", async () => {
  const cli = setUp((call) => {
    if (call.method === "POST" && call.path === `/v1/cloud-coding/approvals/${PENDING_APPROVAL.id}/decision`) {
      return { body: { ...PENDING_APPROVAL, status: "denied" } }
    }
    return undefined
  }, { interactive: true })

  assert.equal(await cli.run("approvals", "deny", PENDING_APPROVAL.id), 0)
  assert.deepEqual(cli.sent("POST", `/v1/cloud-coding/approvals/${PENDING_APPROVAL.id}/decision`)[0]?.body, { decision: "deny" })
  assert.match(cli.out.at(-1) ?? "", /Denied push approval/)
})

test("agents connectors add/remove passes built-in connector ids computer and github-cloud-coding", async () => {
  const cli = setUp((call) => {
    if (call.method === "POST" && call.path === `/v1/personal-agents/${AGENT.agent.id}/connectors`) {
      return { body: { changed: true, connectionId: "github-cloud-coding", name: "Cloud coding", enabled: true } }
    }
    if (call.method === "DELETE" && call.path === `/v1/personal-agents/${AGENT.agent.id}/connectors/github-cloud-coding`) {
      return { body: { changed: true, connectionId: "github-cloud-coding", name: "Cloud coding", enabled: false } }
    }
    return undefined
  }, { interactive: true })

  assert.equal(await cli.run("agents", "connectors", "add", "Harness Maintainer", "github-cloud-coding"), 0)
  assert.deepEqual(cli.sent("POST", `/v1/personal-agents/${AGENT.agent.id}/connectors`)[0]?.body, { connectionId: "github-cloud-coding" })

  assert.equal(await cli.run("agents", "connectors", "remove", "Harness Maintainer", "github-cloud-coding"), 0)
  assert.equal(cli.sent("DELETE", `/v1/personal-agents/${AGENT.agent.id}/connectors/github-cloud-coding`).length, 1)
})
