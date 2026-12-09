import assert from "node:assert/strict"
import { test } from "node:test"
import { harness } from "./harness.ts"

const PROVIDERS = "/v1/inference-providers"
const ANTHROPIC = {
  id: "provider_1", providerId: "anthropic", name: "Anthropic", status: "active",
  modelGroups: [],
  credentialSets: [{ id: "set_1", name: "Default credentials", status: "active", configured: true }],
  accessGrants: [],
}
const OPENAI = { ...ANTHROPIC, id: "provider_2", providerId: "openai", name: "OpenAI" }
const SONNET = { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" }
const HAIKU = { id: "claude-haiku-5-5", name: "Claude Haiku 5.5" }
const GPT = { id: "gpt-6-luna", name: "GPT-6 Luna" }

type Model = { id: string; name: string }

function setUp(anthropicModels: Model[] = [SONNET, HAIKU], openaiModels: Model[] = [GPT]) {
  const cli = harness({
    env: { OPENWORK_API_KEY: "den_key" },
    routes: ({ method, path }) => {
      if (method !== "GET") return undefined
      if (path === PROVIDERS) return { body: { inferenceProviders: [ANTHROPIC, OPENAI] } }
      if (path === `${PROVIDERS}/${ANTHROPIC.id}/models`) return { body: { models: anthropicModels } }
      if (path === `${PROVIDERS}/${OPENAI.id}/models`) return { body: { models: openaiModels } }
      return undefined
    },
  })
  return { ...cli, lastError: () => JSON.parse(cli.err.at(-1) ?? "null"), lastJson: () => JSON.parse(cli.out.at(-1) ?? "null") }
}

test("models allow lists available models by provider when the model is unknown", async () => {
  const cli = setUp()
  assert.equal(await cli.run("models", "allow", "unknown", "--everyone"), 1)
  const error = cli.lastError()
  assert.equal(error.error, "unknown_model")
  assert.match(error.message, /claude-sonnet-5-5 \(Anthropic\), claude-haiku-5-5 \(Anthropic\), gpt-6-luna \(OpenAI\)/)
  assert.match(error.message, /Use an id from the list/)
  assert.deepEqual(error.details, { available: [{ provider: "Anthropic", ...SONNET }, { provider: "Anthropic", ...HAIKU }, { provider: "OpenAI", ...GPT }] })
  assert.equal(cli.calls.filter((call) => call.method === "POST").length, 0)
})

test("models allow caps the message but keeps the full list in details", async () => {
  const catalog = Array.from({ length: 15 }, (_, index) => ({ id: `model-${String(index + 1).padStart(2, "0")}`, name: `Model ${index + 1}` }))
  const cli = setUp(catalog, [])
  assert.equal(await cli.run("models", "allow", "unknown", "--everyone"), 1)
  const error = cli.lastError()
  assert.equal(error.error, "unknown_model")
  assert.match(error.message, /model-12 \(Anthropic\) and 3 more/)
  assert.doesNotMatch(error.message, /model-13/)
  assert.deepEqual(error.details, { available: catalog.map((model) => ({ provider: "Anthropic", ...model })) })
})

test("models allow says when the active providers have no models", async () => {
  const cli = setUp([], [])
  assert.equal(await cli.run("models", "allow", "unknown", "--everyone"), 1)
  const error = cli.lastError()
  assert.equal(error.error, "unknown_model")
  assert.match(error.message, /No models are available from this organization's active providers/)
  assert.deepEqual(error.details, { available: [] })
})

test("models allow only lists models from the selected provider", async () => {
  const cli = setUp()
  assert.equal(await cli.run("models", "allow", "sonnet", "--everyone", "--provider", "OpenAI"), 1)
  const error = cli.lastError()
  assert.equal(error.error, "unknown_model")
  assert.match(error.message, /gpt-6-luna \(OpenAI\)/)
  assert.doesNotMatch(error.message, /claude-sonnet-5-5/)
  assert.deepEqual(error.details, { available: [{ provider: "OpenAI", ...GPT }] })
  assert.equal(cli.sent("GET", `${PROVIDERS}/${ANTHROPIC.id}/models`).length, 0)
})

test("models allow reports an Opus miss but still matches Sonnet by substring", async () => {
  const cli = setUp()
  assert.equal(await cli.run("models", "allow", "opus", "--everyone"), 1)
  assert.equal(cli.lastError().error, "unknown_model")
  assert.match(cli.lastError().message, /No model matches "opus"/)
  assert.equal(await cli.run("models", "allow", "sonnet", "--everyone", "--dry-run"), 0)
  assert.deepEqual(cli.lastJson().requests[0]?.body, { name: SONNET.name, modelIds: [SONNET.id] })
})

test("models allow still asks for more of the id when multiple models match", async () => {
  const cli = setUp()
  assert.equal(await cli.run("models", "allow", "claude", "--everyone"), 1)
  assert.deepEqual(cli.lastError(), {
    error: "ambiguous_model",
    message: '2 models match "claude": claude-sonnet-5-5 (Anthropic), claude-haiku-5-5 (Anthropic). Type more of the id.',
  })
})
