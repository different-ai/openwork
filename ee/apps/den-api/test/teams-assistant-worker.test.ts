import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { answerActivity, progressActivity } from "../src/teams-assistant/cards.js"
import { processTeamsTurn } from "../src/teams-assistant/worker.js"

type Turn = Parameters<typeof processTeamsTurn>[0]
type Deps = Parameters<typeof processTeamsTurn>[1]
type Activity = Parameters<Deps["transport"]["reply"]>[1]

type Delivery =
  | { kind: "reply"; turn: Turn; activity: Activity }
  | { kind: "update"; turn: Turn; id: string; activity: Activity }

function fixture() {
  const config = {
    appId: "test-app",
    appSecret: "unused-test-secret",
    tenantId: "test-tenant",
    organizationId: "test-org",
    bindings: {},
    redisUrl: "redis://redis.invalid",
  }
  const turn: Turn = {
    id: "incoming-message",
    tenantId: config.tenantId,
    aadId: "test-aad-user",
    conversationId: "channel-conversation",
    serviceUrl: "https://smba.trafficmanager.net/amer/",
    rootId: "thread-root",
    text: "Check the release status",
    personal: false,
  }
  const actor = { userId: "test-user", memberId: "test-member", organizationId: config.organizationId }
  const activityId = "bot-reply"
  const deliveries: Delivery[] = []
  const values = new Map<string, string>()
  const store: Deps["store"] = {
    enqueue: async () => true,
    claim: async () => null,
    renew: async () => true,
    finish: async () => {},
    get: async (key) => values.get(key) ?? null,
    put: async (key, value) => { values.set(key, value) },
    close: () => {},
  }
  const deps: Deps = {
    config,
    store,
    transport: {
      async reply(turn, activity) {
        deliveries.push({ kind: "reply", turn, activity: structuredClone(activity) })
        return activityId
      },
      async update(turn, id, activity) {
        deliveries.push({ kind: "update", turn, id, activity: structuredClone(activity) })
      },
    },
    resolve: async () => actor,
    run: async () => "The release is ready.",
  }
  return { turn, actor, activityId, deliveries, deps }
}

describe("Teams assistant worker", { concurrency: true }, () => {
  test("rechecks membership after enqueue and does not run a revoked member's turn", async () => {
    const { turn, actor, deliveries, deps } = fixture()
    let member = true
    let runCount = 0
    const lookups: Array<[Deps["config"], Turn]> = []
    deps.resolve = async (config, incoming) => {
      lookups.push([config, incoming])
      return member ? actor : null
    }
    deps.run = async () => {
      runCount++
      return "This answer must not be delivered."
    }

    assert.deepEqual(await deps.resolve(deps.config, turn), actor)
    assert.equal(await deps.store.enqueue(turn), true)
    lookups.length = 0
    member = false
    await processTeamsTurn(turn, deps)

    assert.deepEqual(lookups, [[deps.config, turn]])
    assert.equal(runCount, 0)
    assert.deepEqual(deliveries, [])
  })

  test("withholds the final answer if membership is revoked while the turn runs", async () => {
    const { turn, actor, deliveries, deps } = fixture()
    let member = true
    deps.resolve = async () => member ? actor : null
    deps.run = async () => {
      member = false
      return "This answer must not be delivered."
    }

    await processTeamsTurn(turn, deps)

    assert.equal(member, false, "the runner reached the revocation point")
    assert.deepEqual(deliveries, [{ kind: "reply", turn, activity: progressActivity("Working on it…", turn.id) }])
  })

  test("updates the thread reply with progress while the authenticated turn runs", async () => {
    const { turn, actor, activityId, deliveries, deps } = fixture()
    const text = "Checking the release notes…"
    let liveDeliveries: Delivery[] = []
    let runContext: Pick<Parameters<Deps["run"]>[0], "actor" | "turn" | "store" | "signal"> | undefined
    deps.run = async ({ turn, actor, store, progress, signal }) => {
      runContext = { turn, actor, store, signal }
      await progress(text)
      liveDeliveries = deliveries.slice()
      return "The release is ready."
    }

    await processTeamsTurn(turn, deps)

    assert.ok(runContext, "the turn runner was called")
    assert.deepEqual(runContext.turn, turn)
    assert.deepEqual(runContext.actor, actor)
    assert.equal(runContext.store, deps.store)
    assert.ok(runContext.signal instanceof AbortSignal)
    assert.equal(liveDeliveries[0]?.kind, "reply")
    assert.deepEqual(liveDeliveries[0]?.turn, turn)
    assert.deepEqual(liveDeliveries.at(-1), { kind: "update", turn, id: activityId, activity: progressActivity(text, turn.id) })
  })

  test("replaces the progress reply with the final answer and removes its controls", async () => {
    const { turn, activityId, deliveries, deps } = fixture()
    const answer = "The release is ready."
    deps.run = async () => answer

    await processTeamsTurn(turn, deps)

    assert.equal(deliveries.filter(({ kind }) => kind === "reply").length, 1)
    assert.ok(deliveries[0]?.activity.attachments, "the original reply is a progress card")
    assert.deepEqual(deliveries.at(-1), { kind: "update", turn, id: activityId, activity: answerActivity(answer) })
  })
})
