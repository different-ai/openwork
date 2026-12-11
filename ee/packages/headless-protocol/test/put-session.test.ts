import assert from "node:assert/strict"
import { test } from "node:test"
import { createHeadlessRunnerClient } from "../src/client.ts"

const id = "hs_agent_chat"
const chat = { title: "Standing chat", instructions: "", files: true, computer: false, owner: "fixture-owner", profile: "agent_chat", strict: true } as const
const classicBody = '{"title":"Standing chat","instructions":"","files":true,"computer":false,"owner":"fixture-owner","profile":"agent_chat"}'
const durableBody = '{"title":"Standing chat","instructions":"","files":true,"computer":false,"owner":"fixture-owner","profile":"agent_chat","engine":"pi-durable"}'
const saved = { id, profile: "agent_chat" }

function fixture(responses: Array<{ status: number; body: object }>) {
  const bodies: string[] = []
  const client = createHeadlessRunnerClient({
    config: { url: "http://localhost:44700", token: "fixture-runner-token" },
    maxTokenTtlMs: 1000,
    mintToken: async () => assert.fail("no token should be minted"),
    fetch: async (input, init) => {
      assert.equal(String(input), `http://localhost:44700/v1/sessions/${id}`)
      assert.equal(init?.method, "PUT")
      const body = init.body
      assert.ok(typeof body === "string")
      const response = responses[bodies.length]
      assert.ok(response, "unexpected extra request")
      bodies.push(body)
      return Response.json(response.body, { status: response.status })
    },
  })
  return { client, bodies }
}

test("putSession sends the original bytes when no engine is requested", async () => {
  const { client, bodies } = fixture([{ status: 201, body: saved }, { status: 200, body: saved }])
  assert.deepEqual(await client.putSession(id, chat), { ok: true, value: { id, created: true } })
  assert.deepEqual(await client.putSession(id, { ...chat, engine: undefined }), { ok: true, value: { id, created: false } })
  assert.deepEqual(bodies, [classicBody, classicBody])
})

test("putSession sends and reports the requested engine", async () => {
  const { client, bodies } = fixture([{ status: 201, body: { ...saved, engine: "pi-durable" } }])
  assert.deepEqual(await client.putSession(id, { ...chat, engine: "pi-durable" }), { ok: true, value: { id, created: true, engine: "pi-durable" } })
  assert.deepEqual(bodies, [durableBody])
})

test("office review can be switched off and older runners retain the other settings", async () => {
  const ok = { status: 200, body: { id } }
  const { client, bodies } = fixture([ok, ok, { status: 400, body: { error: "invalid_request" } }, ok])
  const settings = { files: true, teachingNavigation: true, strict: true }
  for (const officeVisualReview of [true, false, true]) {
    const response = await client.putSession(id, { ...settings, officeVisualReview })
    assert.equal(response.ok, true)
  }
  const base = { files: true, teachingNavigation: true }
  assert.deepEqual(bodies.map(body => JSON.parse(body)), [
    { ...base, officeVisualReview: true }, { ...base, officeVisualReview: false },
    { ...base, officeVisualReview: true }, base,
  ])
})

const olderRunnerRefusal = { error: "invalid_request", issues: [{ code: "unrecognized_keys", keys: ["engine"], path: [] }] }

test("putSession retries once when an older runner does not recognize the engine field", async () => {
  const { client, bodies } = fixture([{ status: 400, body: olderRunnerRefusal }, { status: 201, body: saved }])
  assert.deepEqual(await client.putSession(id, { ...chat, engine: "pi-durable" }), { ok: true, value: { id, created: true } })
  assert.deepEqual(bodies, [durableBody, classicBody])
})

test("putSession retries once when a runner from the first engine release has its engine setting off", async () => {
  const { client, bodies } = fixture([{ status: 400, body: { error: "engine_unavailable" } }, { status: 201, body: saved }])
  assert.deepEqual(await client.putSession(id, { ...chat, engine: "pi-durable" }), { ok: true, value: { id, created: true } })
  assert.deepEqual(bodies, [durableBody, classicBody])
})

test("putSession returns a failed retry without trying again", async () => {
  const { client, bodies } = fixture([{ status: 400, body: olderRunnerRefusal }, { status: 400, body: { error: "invalid_request" } }])
  assert.deepEqual(await client.putSession(id, { ...chat, engine: "pi-durable" }), { ok: false, status: 400, error: "invalid_request" })
  assert.deepEqual(bodies, [durableBody, classicBody])
})

test("putSession does not retry unrelated errors or a request without the engine", async () => {
  for (const response of [
    { status: 400, body: { error: "invalid_session_id" }, error: "invalid_session_id" },
    { status: 400, body: {}, error: "headless_agent_chat_unavailable" },
    { status: 400, body: { error: "engine_requires_agent_chat" }, error: "engine_requires_agent_chat" },
    { status: 500, body: { error: "internal_error" }, error: "internal_error" },
  ]) {
    const { client, bodies } = fixture([response])
    assert.deepEqual(await client.putSession(id, { ...chat, engine: "pi-durable" }), { ok: false, status: response.status, error: response.error })
    assert.deepEqual(bodies, [durableBody])
  }
  const { client, bodies } = fixture([{ status: 400, body: { error: "invalid_request" } }])
  assert.deepEqual(await client.putSession(id, chat), { ok: false, status: 400, error: "invalid_request" })
  assert.deepEqual(bodies, [classicBody])
})

test("putSession still requires the runner to echo the agent chat profile", async () => {
  const { client, bodies } = fixture([{ status: 201, body: { id, engine: "pi-durable" } }])
  assert.deepEqual(await client.putSession(id, { ...chat, engine: "pi-durable" }), { ok: false, status: 201, error: "headless_agent_chat_unavailable" })
  assert.deepEqual(bodies, [durableBody])
})

test("putSession never sends an engine for a non-agent chat", async () => {
  const { client, bodies } = fixture([{ status: 201, body: { id } }])
  const input = { title: "Ordinary chat", engine: "pi-durable" }
  assert.deepEqual(await client.putSession(id, input), { ok: true, value: { id, created: true } })
  assert.deepEqual(bodies, ['{"title":"Ordinary chat"}'])
})
