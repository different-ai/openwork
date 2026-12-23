import assert from "node:assert/strict"
import { test } from "node:test"
import { PreferenceRefusal } from "../src/model-preferences/resolve.js"
import { createSlackRunner, slackTurnModel, type HeadlessDeps, type SlackSessionSettings } from "../src/slack-assistant/headless.js"

const speaker = { organizationId: "org_1", userId: "user_speaker", memberId: "member_speaker" }
const turn = { sessionId: "session_1", messageId: "message_1", prompt: "hello" }
const agentSettings: SlackSessionSettings = {
  instructions: "Reply to the mention",
  reactions: false,
  tasks: false,
  agentChat: { owner: "agent-slack:org_1:agent_1:member_speaker" },
}
const selected = { model: "speaker/slack-alias", choice: { providerId: "gateway_1", modelId: "slack-model" }, source: "team" } as const

function runnerDeps(mintToken: HeadlessDeps["mintToken"], onPost: () => void): HeadlessDeps {
  return {
    config: { url: "https://runner.test", token: "t".repeat(32) },
    maxTokenTtlMs: 60_000,
    mintToken,
    fetch: async (input, init) => {
      const request = new Request(input, init)
      if (request.method === "GET") return Response.json({ turns: [], messages: [], finalAssistantText: "" })
      if (request.method === "PUT") return Response.json({ id: turn.sessionId, profile: "agent_chat" })
      assert.equal(request.method, "POST")
      assert.equal((await request.json()).model, selected.model)
      onPost()
      return Response.json({ state: "accepted", turn: { profile: "agent_chat" } }, { status: 202 })
    },
  }
}

for (const [label, settings] of [["ordinary reply", undefined], ["shared agent mention", agentSettings]] as const) {
  test(`a Slack ${label} dispatches the linked speaker's Slack preference`, async () => {
    let posts = 0
    let minted = 0
    const runner = createSlackRunner(speaker, runnerDeps(async ({ organizationId, userId, model }) => {
      minted += 1
      assert.deepEqual({ organizationId, userId, model }, { organizationId: speaker.organizationId, userId: speaker.userId, model: selected.model })
      return { token: "fake-token", modelAccess: { baseUrl: "https://models.test", apiKey: "fake-key", protocol: "openai" } }
    }, () => { posts += 1 }))
    const result = await runner.send({ ...turn, settings, resolveModel: () => slackTurnModel(speaker, "installation-model", {
      preference: async (actor, experience) => {
        assert.deepEqual(actor, speaker)
        assert.equal(experience, "slack")
        return selected
      },
      cloudModel: async () => assert.fail("Slack preferences must precede shared cloud selection"),
    }) })
    assert.deepEqual(result, { ok: true, accepted: true })
    assert.equal(minted, 1)
    assert.equal(posts, 1)
  })
}

test("an explicit turn model is not replaced by the Slack preference", async () => {
  let posts = 0
  let resolutions = 0
  const runner = createSlackRunner(speaker, runnerDeps(async ({ model }) => {
    assert.equal(model, selected.model)
    return { token: "fake-token" }
  }, () => { posts += 1 }))
  const result = await runner.send({ ...turn, model: selected.model, resolveModel: async () => {
    resolutions += 1
    return "another-model"
  } })
  assert.deepEqual(result, { ok: true, accepted: true })
  assert.equal(posts, 1)
  assert.equal(resolutions, 0)
})

test("without an applicable Slack preference the existing cloud selection receives the installation fallback", async () => {
  const result = await slackTurnModel(speaker, "installation-model", {
    preference: async () => null,
    cloudModel: async (actor, fallback) => {
      assert.deepEqual(actor, speaker)
      assert.equal(fallback, "installation-model")
      return "shared-cloud-model"
    },
  })
  assert.equal(result, "shared-cloud-model")
})

for (const [reason, status, error] of [
  ["budget_exhausted", "blocked", "slack_model_budget_exhausted"],
  ["no_usable_model", "blocked", "slack_model_preference_blocked"],
  ["spend_unverified", "unverified", "slack_model_preference_unverified"],
] as const) {
  test(`a Slack preference refusal (${reason}) ends the turn without a model switch`, async () => {
    const unexpected: string[] = []
    const runner = createSlackRunner(speaker, runnerDeps(
      async () => { unexpected.push("mint"); return { token: "fake-token" } },
      () => { unexpected.push("post") },
    ))
    const result = await runner.send({ ...turn, resolveModel: () => slackTurnModel(speaker, "installation-model", {
      preference: async () => { throw new PreferenceRefusal(reason, status) },
      cloudModel: async () => { unexpected.push("legacy"); return "shared-cloud-model" },
    }) })
    assert.deepEqual(result, { ok: false, error, retryable: false })
    assert.deepEqual(unexpected, [])
  })
}
