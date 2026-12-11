import assert from "node:assert/strict"
import { after, test } from "node:test"
import { CloudRuntimeError } from "@openwork-ee/cloud-runtime/orchestrator"
import { eq } from "@openwork-ee/den-db/drizzle"
import { WorkerTable, WorkerTokenTable } from "@openwork-ee/den-db/schema"
import { createHeadlessRunnerClient, type HeadlessRunnerActor, type HeadlessRunnerDeps } from "@openwork-ee/headless-protocol"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { SANDBOX_USE_SUPPORT } from "@openwork/types/den/sandbox-link"
import { bootDen, type Call } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud", CLOUD_RUNTIME_PROVIDER: "stub" } })
after(() => den.close())
const { automationRepeatLimits, executeHeadlessAgent, HEADLESS_AUTOMATION_INSTRUCTIONS, headlessMessageIdForRun } = await import("../../src/automations/headless-agent-executor.js")
const { db } = await import("../../src/db.js")
const { getRuntimeState } = await import("../../src/observability/runtime.js")
const { continueCloudProvisioning } = await import("../../src/routes/workers/shared.js")
const { createSlackRunner, SLACK_REPEAT_LIMITS } = await import("../../src/slack-assistant/headless.js")
const { cloudComputerPlacement } = await import("../../src/sandbox-link/cloud-computers.js")
const { sandboxSessionFields } = await import("../../src/sandbox-link/runner-session.js")
const { CLOUD_INSTANCE_BACKEND } = await import("../../src/workers/cloud-constants.js")
const { recoverClaimedCloudWorker, wakeCloudWorker } = await import("../../src/workers/cloud-lifecycle.js")
const { provisionWorker } = await import("../../src/workers/provisioner.js")

async function organization(name: string) {
  const { orgId, owner } = await den.createOrg(await den.signUp(name), `${name} workspace`)
  const call = den.as(owner, orgId)
  const setFeature = async (feature: string, enabled: boolean) => {
    assert.equal((await den.setFeature(orgId, feature, enabled)).status, 200)
  }
  return {
    orgId,
    owner,
    setFeature,
    async saveLink() {
      const saved: Call = await call("PUT", "/v1/org/sandbox-link", {
        url: "https://differently.example", projectId: "project_example", template: "example", apiKey: "fake-project-key",
      })
      assert.equal(saved.status, 200)
    },
  }
}

const title = "Example task"
const runId = "atr_example"
const runnerSessionId = "hs_example"
const settings = { instructions: "Reply in Slack", reactions: true, tasks: true, computer: true }
const slackBody = { title, instructions: settings.instructions, repeats: SLACK_REPEAT_LIMITS, computer: true, reactions: true, tasks: true }
const automationBody = { title: `Automation: ${title}`, instructions: HEADLESS_AUTOMATION_INSTRUCTIONS, repeats: automationRepeatLimits(60_000), computer: true }

function runner() {
  const creates: Array<{ method: string; body: string }> = []
  const deps: HeadlessRunnerDeps = {
    config: { url: "https://runner.example", token: "fake-runner-token" },
    maxTokenTtlMs: 60_000,
    mintToken: async () => ({ token: "fake-turn-token" }),
    fetch: async (input, init) => {
      const req = new Request(input, init)
      const { pathname } = new URL(req.url)
      if (req.method === "PUT" || pathname === "/v1/sessions") {
        creates.push({ method: req.method, body: await req.text() })
        return Response.json(req.method === "PUT" ? { id: pathname.split("/").at(-1), profile: "agent_chat" } : { id: runnerSessionId }, { status: 201 })
      }
      if (req.method === "POST" && pathname === `/v1/sessions/${runnerSessionId}/turns`) return Response.json({ state: "accepted" }, { status: 202 })
      assert.equal(req.method, "GET")
      assert.equal(pathname, `/v1/sessions/${runnerSessionId}`)
      return Response.json({
        turns: [{ messageId: headlessMessageIdForRun(runId), status: "completed", model: "example", error: null }],
        messages: [], finalAssistantText: "Done.",
      })
    },
  }
  return { deps, creates }
}

const noResolution = () => { throw new Error("This path must not look up sandbox placement.") }

async function runAutomation(actor: HeadlessRunnerActor, memberId: string, deps: HeadlessRunnerDeps, computer: boolean) {
  const result = await executeHeadlessAgent({
    organizationId: actor.organizationId, ownerMemberId: memberId, automationRunId: runId, automationName: title,
    action: { kind: "agent", instructions: "Prepare a report.", model: { providerId: "example", modelId: "example" } },
    maximumRuntimeMs: 60_000, previousReceipt: null, signal: new AbortController().signal, onAdmitted: async () => {},
    forAgent: true, mcpScopes: ["openwork:example"],
  }, {
    client: createHeadlessRunnerClient(deps), stillHeadless: async () => true, agentComputerOn: async () => computer,
    gatewayCatalog: async () => ({ defaultModel: "example", models: [{ id: "example", name: "Example", provider: "example" }], verified: true }),
    sleep: async () => {}, ...(computer ? {} : { resolveSandboxLink: noResolution }),
  })
  assert.equal(result.ok, true)
}

test("ordinary Slack and Automation sessions add IDs only with a computer and an enabled link", async () => {
  const org = await organization("Example session owner")
  const actor = { organizationId: org.orgId, userId: org.owner.userId }
  const fields = { differentlyUserId: actor.userId, differentlyOrganizationId: actor.organizationId }
  async function assertSessionBodies(enabled: boolean) {
    assert.deepEqual(await sandboxSessionFields(actor.organizationId, actor.userId), enabled ? fields : {})
    const { deps, creates } = runner()
    assert.deepEqual(await createSlackRunner(actor, deps).create({ title, settings }), { ok: true, sessionId: runnerSessionId })
    await runAutomation(actor, org.owner.memberId, deps, true)
    assert.deepEqual(creates, [slackBody, automationBody].map((body) => ({
      method: "POST", body: JSON.stringify({ ...body, ...(enabled ? fields : {}) }),
    })))
  }

  await org.setFeature("sandboxLink", true)
  await assertSessionBodies(false)
  await org.saveLink()
  await assertSessionBodies(true)
  const { deps, creates } = runner()
  const slack = createSlackRunner(actor, deps, { resolveSandboxLink: noResolution })
  assert.deepEqual(await slack.create({ title, settings: { ...settings, computer: false } }), { ok: true, sessionId: runnerSessionId })
  await runAutomation(actor, org.owner.memberId, deps, false)
  const owner = `agent-slack:${org.orgId}:example:${org.owner.memberId}`
  assert.equal((await slack.create({ title, settings: { ...settings, agentChat: { owner } } })).ok, true)
  const { computer: _computer, ...withoutComputer } = automationBody
  assert.deepEqual(creates, [
    { method: "POST", body: JSON.stringify({ ...slackBody, computer: false }) },
    { method: "POST", body: JSON.stringify(withoutComputer) },
    { method: "PUT", body: JSON.stringify({ title, instructions: settings.instructions, repeats: SLACK_REPEAT_LIMITS, computer: true, owner, profile: "agent_chat" }) },
  ])

  await org.setFeature("workbotDifferently", true)
  await org.setFeature("sandboxLink", false)
  await assertSessionBodies(false)
})

test("cloud provisioning uses the same built-in provider without a link and with a link and both flags on", async () => {
  const org = await organization("Example cloud owner")
  const input = {
    workerId: createDenTypeId("worker"), name: "Example computer", orgId: normalizeDenTypeId("organization", org.orgId),
    hostToken: "fake-host-token", clientToken: "fake-client-token", activityToken: "fake-activity-token",
  }
  const expected = await provisionWorker(input)
  assert.equal(expected.provider, "stub")
  const provisioned: (typeof expected)[] = []
  const statuses: string[] = []
  for (const source of ["none", "organization"] as const) {
    if (source === "organization") {
      await org.setFeature("sandboxLink", true)
      await org.setFeature("workbotDifferently", true)
      await org.saveLink()
    }
    const placement = await cloudComputerPlacement(org.orgId)
    assert.equal(placement.provision, provisionWorker)
    assert.deepEqual(placement.decision, {
      use: "cloud_computer", backend: "builtin", enabled: false, source,
      reason: "not_supported", missing: SANDBOX_USE_SUPPORT.cloud_computer.missing,
      managedBy: source === "organization" ? "admin" : null,
    })
    await continueCloudProvisioning(input, {
      getOpenWorkWebAccess: async () => ({ hasAccess: true }),
      store: {
        touchProvisioningWorker: async () => {},
        updateWorkerStatus: async ({ status }) => { statuses.push(status) },
        insertWorkerInstance: async ({ provisioned: instance }) => { provisioned.push(instance) },
      },
    })
  }
  assert.deepEqual(provisioned, [expected, expected])
  assert.deepEqual(statuses, [expected.status, expected.status])
})

test("shared computer allocation and missing-instance recovery keep the built-in provider with both flags on", async (t) => {
  const org = await organization("Example recovery owner")
  await org.setFeature("sandboxLink", true)
  await org.setFeature("workbotDifferently", true)
  await org.saveLink()

  const placements: unknown[] = []
  const runtime = getRuntimeState()
  const previousEmitter = runtime.emitProviderLog
  runtime.emitProviderLog = (level, message, fields) => {
    if (message === "worker provisioning sandbox placement") {
      placements.push([level, fields.component, fields.worker_id, fields.sandbox_backend, fields.sandbox_reason, fields.sandbox_missing])
    }
  }
  t.after(() => { runtime.emitProviderLog = previousEmitter })

  const providerCalls: string[] = []
  const placementsExpected: unknown[] = []
  for (const [status, recover] of [["stopped", wakeCloudWorker], ["provisioning", recoverClaimedCloudWorker]] as const) {
    const workerId = createDenTypeId("worker")
    const name = `example-${status}`
    await db.insert(WorkerTable).values({
      id: workerId, org_id: normalizeDenTypeId("organization", org.orgId), name, shared_name: name,
      destination: "cloud", status, sandbox_backend: CLOUD_INSTANCE_BACKEND,
    })
    await db.insert(WorkerTokenTable).values((["host", "client", "activity"] as const).map((scope) => ({
      id: createDenTypeId("workerToken"), worker_id: workerId, scope, token: `fake-${scope}-${workerId}`,
    })))
    await recover(workerId, {
      wakeWorker: async () => { throw new CloudRuntimeError("instance_missing", "No example instance is available.") },
      provisionWorker: async (input) => {
        assert.equal(input.workerId, workerId)
        const result = await provisionWorker(input)
        providerCalls.push(result.provider)
        return { ...result, status: "healthy" }
      },
      materializeProviders: async () => ({ ok: true, status: "noop", fingerprint: "none", providers: 0, missingMemberCredentials: [] }),
    })
    const [worker] = await db.$primary.select({ status: WorkerTable.status }).from(WorkerTable).where(eq(WorkerTable.id, workerId))
    assert.equal(worker?.status, "healthy")
    placementsExpected.push(["debug", "cloud_lifecycle", workerId, "builtin", "not_supported", SANDBOX_USE_SUPPORT.cloud_computer.missing])
  }
  assert.deepEqual(providerCalls, ["stub", "stub"])
  assert.deepEqual(placements, placementsExpected)
})
