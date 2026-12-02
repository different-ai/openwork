import assert from "node:assert/strict"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import {
  CloudCodingStagedChangeTable as StagedChanges,
  CloudCodingTaskTable as Tasks,
} from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import {
  cloudCodingGatewaySetupSchema,
  cloudCodingPushApprovalListSchema,
  cloudCodingPushApprovalSchema,
} from "@openwork/types/den/cloud-coding"
import { personalAgentConnectorChangeSchema, personalAgentDetailSchema } from "@openwork/types/den/personal-agents"
import { z } from "zod"
import { startFakeGithubGit } from "./cloud-coding-fake-github-git.js"
import { bootDen, field, summary, type Call } from "./harness.js"

const github = await startFakeGithubGit()
after(() => github.close())

const den = await bootDen({
  env: {
    ...github.env,
    DEN_DEPLOYMENT: "cloud",
    DEN_AUDIT_CAPTURE_ENABLED: "true",
    DEN_AUDIT_SELF_HOSTED_ENABLED: "true",
  },
})
after(() => den.close())

const { createCloudCodingTask } = await import("../../src/cloud-coding/tasks.js")
const { findCloudCodingRepository } = await import("../../src/cloud-coding/installation.js")
const { db } = await import("../../src/db.js")

const root = "/v1/cloud-coding"
const gateway = `${root}/gateway`
const approvalsRoot = `${root}/approvals`
const fullName = "acme/platform"
const initial = { "README.md": "Original\n", "src/index.ts": "export const ok = true\n" }
const baseSha = await github.seedRepository(fullName, initial)

github.addRepository({ id: 101, full_name: fullName, default_branch: "main", private: true, archived: false })
github.addInstallation({
  id: 501,
  account: { id: 701, login: "acme", type: "Organization" },
  repository_selection: "selected",
  suspended_at: null,
  html_url: `${github.url}/settings/installations/501`,
  repositoryIds: [101],
})
github.addUser({ id: 11, login: "dana-reyes", name: "Dana Reyes", installationIds: [501], writableRepositoryIds: [101] })

const owner = await den.signUp("Dana Reyes", "dana@acme.test")
const org = await den.createOrg(owner, "Acme Corp")
const unlinked = await den.newMember(owner, org.orgId, "Sam Okafor")
const asDana = den.as(org.owner, org.orgId)
const asSam = den.as(unlinked, org.orgId)
const organizationId = normalizeDenTypeId("organization", org.orgId)
const danaMemberId = normalizeDenTypeId("member", org.owner.memberId)

function expectStatus(result: Call, code: number) {
  assert.equal(result.status, code, summary(result))
  return result.body
}

async function connectGithub(call: typeof asDana, githubId: number, installationId?: number) {
  const start = installationId
    ? await call("POST", `${root}/github/install/start`, {})
    : await call("POST", `${root}/github/link/start`)
  const url = new URL(z.string().parse(field(expectStatus(start, 200), "redirectUrl")))
  const done = await call("POST", `${root}/github/callback`, {
    state: url.searchParams.get("state"),
    code: github.issueCode(githubId),
    installationId,
  })
  assert.equal(field(expectStatus(done, 200), "outcome"), installationId ? "connected" : "linked")
}

expectStatus(await den.setFeature(org.orgId, "cloudCoding", true), 200)
expectStatus(await den.setFeature(org.orgId, "personalAgents", true), 200)
expectStatus(await den.setFeature(org.orgId, "agentConnectorChanges", true), 200)
await connectGithub(asDana, 11, 501)

const repo = await findCloudCodingRepository({ organizationId, fullName })
assert.ok(repo)

const createdAgent = expectStatus(
  await asDana("POST", "/v1/personal-agents", { name: "Harness Maintainer", brief: "Fix recurring harness bugs." }),
  201,
)
const agent = personalAgentDetailSchema.parse(createdAgent).agent
const agentId = normalizeDenTypeId("personalAgent", agent.id)

async function startGatewayTask(title: string, linkedAgentId: typeof agentId | null = agentId) {
  const { task, setupCode } = await createCloudCodingTask({
    organizationId,
    memberId: danaMemberId,
    agentId: linkedAgentId,
    repository: repo!,
    baseBranch: "main",
    title,
    origin: { surface: "workbot", conversationId: null, runTokenId: null, runnerMessageId: null, workerId: null },
  })
  const redeemed = await den.request(null, "POST", `${gateway}/setup`, { body: { code: setupCode } })
  const setup = cloudCodingGatewaySetupSchema.parse(expectStatus(redeemed, 200))
  return { taskId: task.id, token: setup.token }
}

async function requestPush(token: string, branch: string, content: string, title = "Fix harness bug") {
  const res = await den.request(token, "POST", `${gateway}/push-approvals`, {
    body: {
      title,
      body: "Automated regression-tested fix.",
      tests: { status: "passed", command: "pnpm test", summary: "3 passed" },
      changeSet: {
        branch,
        baseSha,
        commitMessage: title,
        files: [
          { path: "src/index.ts", mode: "100644", contentBase64: Buffer.from(content, "utf8").toString("base64") },
        ],
      },
    },
  })
  const parsed = z.object({ approval: cloudCodingPushApprovalSchema }).parse(expectStatus(res, 201))
  return parsed.approval
}

async function stagedRowsFor(approvalId: string) {
  return db.$primary
    .select()
    .from(StagedChanges)
    .where(eq(StagedChanges.approvalId, normalizeDenTypeId("cloudCodingPushApproval", approvalId)))
}

test("flag off: approval stays legacy (no staged blob, Allow once sets approved without pushing)", async () => {
  expectStatus(await den.setFeature(org.orgId, "cloudCodingSyncApprove", false), 200)
  const { token } = await startGatewayTask("Legacy approval flow")
  const approval = await requestPush(token, "fix/legacy-flow", "export const ok = 1\n", "Legacy flow")

  assert.equal((await stagedRowsFor(approval.id)).length, 0)
  assert.equal(approval.agentId, agent.id)
  assert.equal(approval.agentName, "Harness Maintainer")

  const decided = cloudCodingPushApprovalSchema.parse(
    expectStatus(await asDana("POST", `${approvalsRoot}/${approval.id}/decision`, { decision: "allow_once" }), 200),
  )
  assert.equal(decided.status, "approved")
  assert.equal(decided.pullRequest, null)
})

test("flag on: Allow once synchronously pushes and opens PR hours after VM exits, then deletes staged blob", async () => {
  expectStatus(await den.setFeature(org.orgId, "cloudCodingSyncApprove", true), 200)
  const { taskId, token } = await startGatewayTask("Async routine fix")
  const approval = await requestPush(token, "fix/sync-approve-pr", "export const ok = 2\n", "Fix async routine push")

  // Staged encrypted blob exists while pending
  const stagedBefore = await stagedRowsFor(approval.id)
  assert.equal(stagedBefore.length, 1)

  // Simulate the routine VM having shut down and its 1-hour task token having expired hours ago
  await db
    .update(Tasks)
    .set({ tokenExpiresAt: new Date(Date.now() - 2 * 60 * 60_000) })
    .where(eq(Tasks.id, taskId))

  // Approve 2 hours later: Den commits to GitHub and opens the PR synchronously
  const decided = cloudCodingPushApprovalSchema.parse(
    expectStatus(await asDana("POST", `${approvalsRoot}/${approval.id}/decision`, { decision: "allow_once" }), 200),
  )
  assert.equal(decided.status, "pushed")
  assert.ok(decided.headSha, "headSha should be populated immediately")
  assert.ok(decided.pullRequest, "pullRequest should open synchronously on allow_once")
  assert.equal(decided.pullRequest.state, "open")
  assert.match(decided.pullRequest.url, /^http/)
  assert.equal(decided.agentId, agent.id)
  assert.equal(decided.agentName, "Harness Maintainer")

  // Staged blob must be shredded immediately after opening the PR
  assert.equal((await stagedRowsFor(approval.id)).length, 0)

  // Agent filter lists approvals tied to this agent and excludes non-agent approvals
  const nonAgent = await startGatewayTask("Direct human task", null)
  const nonAgentApproval = await requestPush(nonAgent.token, "fix/human-direct", "export const ok = 3\n", "Direct fix")
  const filtered = cloudCodingPushApprovalListSchema.parse(
    expectStatus(await asDana("GET", `${approvalsRoot}?agentId=${agent.id}`), 200),
  )
  assert.ok(filtered.approvals.some((entry) => entry.id === approval.id))
  assert.ok(!filtered.approvals.some((entry) => entry.id === nonAgentApproval.id))
})

test("flag on: deny and supersede immediately delete staged change blobs", async () => {
  expectStatus(await den.setFeature(org.orgId, "cloudCodingSyncApprove", true), 200)
  const { token } = await startGatewayTask("Deny and supersede cleanup")

  const first = await requestPush(token, "fix/first-try", "export const v = 1\n", "First try")
  assert.equal((await stagedRowsFor(first.id)).length, 1)

  // Superseding with a second push request deletes the first staged blob
  const second = await requestPush(token, "fix/second-try", "export const v = 2\n", "Second try")
  assert.equal((await stagedRowsFor(first.id)).length, 0)
  assert.equal((await stagedRowsFor(second.id)).length, 1)

  // Denying the second approval deletes its staged blob immediately
  const denied = cloudCodingPushApprovalSchema.parse(
    expectStatus(await asDana("POST", `${approvalsRoot}/${second.id}/decision`, { decision: "deny" }), 200),
  )
  assert.equal(denied.status, "denied")
  assert.equal(denied.pullRequest, null)
  assert.equal((await stagedRowsFor(second.id)).length, 0)
})

test("built-in connectors Computer and Cloud coding work via /personal-agents/:id/connectors", async () => {
  // Computer works by name and is idempotent
  const addComputer = personalAgentConnectorChangeSchema.parse(
    expectStatus(await asDana("POST", `/v1/personal-agents/${agent.id}/connectors`, { name: "Computer" }), 200),
  )
  assert.deepEqual(addComputer, { changed: true, connectionId: "computer", name: "Computer", enabled: true })

  const addComputerAgain = personalAgentConnectorChangeSchema.parse(
    expectStatus(await asDana("POST", `/v1/personal-agents/${agent.id}/connectors`, { connectionId: "computer" }), 200),
  )
  assert.deepEqual(addComputerAgain, { changed: false, connectionId: "computer", name: "Computer", enabled: true })

  // Cloud coding is refused while agentCloudCoding is off
  expectStatus(await DenCall("POST", `/v1/personal-agents/${agent.id}/connectors`, { name: "Cloud coding" }), 404)

  // Turn on agentCloudCoding: Dana (linked GitHub) can add Cloud coding by name or id
  expectStatus(await den.setFeature(org.orgId, "agentCloudCoding", true), 200)
  const addCloudCoding = personalAgentConnectorChangeSchema.parse(
    expectStatus(await asDana("POST", `/v1/personal-agents/${agent.id}/connectors`, { name: "Cloud coding" }), 200),
  )
  assert.deepEqual(addCloudCoding, { changed: true, connectionId: "github-cloud-coding", name: "Cloud coding", enabled: true })

  // Unlinked member (Sam) creating an agent gets 409 personal_agent_connector_not_ready
  const samAgent = personalAgentDetailSchema.parse(
    expectStatus(await asSam("POST", "/v1/personal-agents", { name: "Sam Helper", brief: "Help Sam." }), 201),
  ).agent
  const unlinkedRes = await asSam("POST", `/v1/personal-agents/${samAgent.id}/connectors`, { name: "Cloud coding" })
  assert.equal(unlinkedRes.status, 409, summary(unlinkedRes))
  assert.equal(field(unlinkedRes.body, "error"), "personal_agent_connector_not_ready")

  // Removing both built-in connectors works cleanly
  const rmCloudCoding = personalAgentConnectorChangeSchema.parse(
    expectStatus(await asDana("DELETE", `/v1/personal-agents/${agent.id}/connectors/github-cloud-coding`), 200),
  )
  assert.deepEqual(rmCloudCoding, { changed: true, connectionId: "github-cloud-coding", name: "Cloud coding", enabled: false })

  const rmComputer = personalAgentConnectorChangeSchema.parse(
    expectStatus(await asDana("DELETE", `/v1/personal-agents/${agent.id}/connectors/computer`), 200),
  )
  assert.deepEqual(rmComputer, { changed: true, connectionId: "computer", name: "Computer", enabled: false })
})

function DenCall(method: "POST", path: string, body: unknown) {
  return asDana(method, path, body)
}
