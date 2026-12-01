import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { after, test, type TestContext } from "node:test"
import { AUTOMATION_FREE_MODEL, automationDetailSchema, automationRunSchema } from "@openwork/types/automations"
import { onRunnerNotification } from "../../src/remote-sessions/work-signal.js"
import { bootDen, field, isRecord, summary } from "./harness.js"

const den = await bootDen()
after(() => den.close())
const { orgId, owner } = await den.createOrg(await den.signUp("Cancellation Owner"), "Cancellation fixtures")
const request = den.as(owner, orgId)
const scope = { organizationId: orgId, ownerMemberId: owner.memberId }
const { automationRepository: repository } = await import("../../src/automations/repository.js")
const { client } = await import("../../src/db.js")

async function queueRun() {
  const at = Date.now() + 120_000
  const created = await request("POST", "/v1/automations", {
    name: "One-off report", schedule: { kind: "once", at, timezone: "UTC" },
    instructions: "Prepare a report.", model: AUTOMATION_FREE_MODEL,
  })
  assert.equal(created.status, 201, summary(created))
  const item = automationDetailSchema.parse(created.body)
  const claim = {
    automation: item.automation, revision: item.revision, scheduledFor: at,
    now: at, leaseOwner: "scheduler-test", leaseMs: 60_000, trigger: "scheduled" satisfies Parameters<typeof repository.claim>[0]["trigger"],
  }
  const queued = await repository.claim(claim)
  assert.equal(queued.kind, "claimed")
  assert.equal(queued.run.status, "queued")
  const duplicate = await repository.claim(claim)
  assert.equal(duplicate.kind, "duplicate")
  assert.equal(duplicate.run.id, queued.run.id)
  return { runId: queued.run.id, run: queued.run, at }
}

async function cancel(runId: string) {
  const response = await request("POST", `/v1/automation-runs/${runId}/cancel`, {})
  assert.equal(response.status, 200, summary(response))
  return automationRunSchema.parse(field(response.body, "run"))
}

function beforeCancellationWrite(t: TestContext, action: () => Promise<void>) {
  if (!("getConnection" in client)) throw new Error("Expected MySQL pool")
  let injected = false
  const methods: Array<"query" | "execute"> = ["query", "execute"]
  for (const method of methods) {
    const original = client[method]
    t.mock.method(client, method, async function (this: typeof client, ...args: unknown[]): Promise<unknown> {
      const [query] = args
      const text = typeof query === "string" ? query : isRecord(query) ? query.sql : undefined
      if (!injected && typeof text === "string" && /^update `automation_run` set /i.test(text) && text.includes("`cancel_requested_at`")) {
        injected = true
        await action()
      }
      return Reflect.apply(original, this, args)
    })
  }
  return () => assert.ok(injected, "interleaved at the cancellation SQL write")
}

async function configureCancellation() {
  const setting = await den.setFeature(orgId, "automationAtomicCancellation", process.env.AUTOMATION_TEST_LEGACY !== "1")
  assert.equal(setting.status, 200, summary(setting))
}

test("cancellation racing the claim deadline preserves the skipped result", async (t) => {
  await configureCancellation()
  const { runId, at, run } = await queueRun()
  const trace = [{ state: { status: { first: "missing", "...": 0 } } }, {
    action: "claim", params: ["first"], state: { status: { first: run.status, "...": 0 }, attempt: { first: run.attemptCount, "...": 0 } },
  }]
  const assertInjected = beforeCancellationWrite(t, async () => {
    trace.push({ action: "requestCancellationRead", params: ["first"], state: { status: { first: run.status, "...": 0 } } })
    const now = at + 61_000
    assert.ok((await repository.expireUnclaimedDesktop({ now, limit: 100 })).includes(runId))
    const expired = await repository.getRunReceipt({ ...scope, runId })
    assert.equal(expired?.run.status, "skipped")
    trace.push({ action: "expireUnclaimedDesktop", params: ["first"], state: { status: { first: expired.run.status, "...": 0 } } })
  })
  const result = await cancel(runId)
  assertInjected()
  trace.push({ action: "requestCancellation", params: ["first"], state: { status: { first: result.status, "...": 0 } } })
  if (process.env.AUTOMATION_TRACE) writeFileSync(process.env.AUTOMATION_TRACE, `${trace.map((step) => JSON.stringify(step)).join("\n")}\n`)
  assert.equal(result.status, "skipped")
  assert.equal(result.error?.code, "runner_unavailable")
  assert.equal(result.finishedAt, at + 61_000)
})

test("cancelling a queued run immediately retires it", async () => {
  await configureCancellation()
  const { runId } = await queueRun()
  assert.equal((await cancel(runId)).status, "cancelled")
})

test("cancellation racing desktop dispatch preserves its lease and notifies the runner", async (t) => {
  await configureCancellation()
  let wakeups = 0
  t.after(onRunnerNotification(scope.organizationId, scope.ownerMemberId, () => { wakeups++ }))
  const { runId, at } = await queueRun()
  const leaseOwner = "desktop:test-runner"
  const assertInjected = beforeCancellationWrite(t, async () => {
    const claimed = await repository.claimDesktop({ ...scope, runId, leaseOwner, leaseMs: 60_000, now: at })
    assert.equal(claimed?.run.status, "running")
  })
  const result = await cancel(runId)
  assertInjected()
  assert.equal(result.status, "running")
  assert.equal(result.attemptCount, 1)
  const heartbeat = await repository.heartbeatDesktop({ runId, leaseOwner, attempt: 1, leaseMs: 60_000, now: at + 1 })
  assert.equal(heartbeat?.cancelRequested, true)
  assert.equal(wakeups, 2, "one committed work notification and one cancellation")
  const notifications = await repository.listRunnerNotifications({ ...scope, after: 0, limit: 100, fromPrimary: true })
  assert.ok(notifications.some((row) => row.run_id === runId && row.event_type === "cancellation"))
})

test("cancellation racing desktop completion preserves its successful result", async (t) => {
  await configureCancellation()
  const { runId, at } = await queueRun()
  const leaseOwner = "desktop:test-runner"
  const claimed = await repository.claimDesktop({ ...scope, runId, leaseOwner, leaseMs: 60_000, now: at })
  assert.equal(claimed?.run.status, "running")
  const assertInjected = beforeCancellationWrite(t, async () => {
    const completed = await repository.complete({
      runId, leaseOwner, attempt: 1, status: "succeeded", now: at + 1,
      resultSummary: "Report prepared.", usage: { inputTokens: null, outputTokens: null, costMicros: null }, error: null,
    })
    assert.equal(completed.status, "succeeded")
  })
  const result = await cancel(runId)
  assertInjected()
  assert.equal(result.status, "succeeded")
  assert.equal(result.finishedAt, at + 1)
  assert.equal(result.resultSummary, "Report prepared.")
})
