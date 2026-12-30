import assert from "node:assert/strict"
import { mock, test } from "node:test"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { Hono, type MiddlewareHandler } from "hono"
import { publicCatalogModel } from "../src/remote-sessions/cloud-catalog.js"

const route = "/v1/cloud/chats/composer"
const organizationId = createDenTypeId("organization")
const userId = createDenTypeId("user")
const modelId = "gwm_fixture"
const models = [{ id: modelId, name: "Fixture model", protocol: "openai" }]
const pass: MiddlewareHandler = async (_c, next) => next()
const warn = mock.fn()
const supportedPersistentModels = mock.fn(async () => new Set<string>())
const catalog = mock.fn(async (_actor: { organizationId: string; userId: string }) => ({ modelId, models }))

mock.module(new URL("../src/middleware/index.ts", import.meta.url), {
  exports: {
    orgMemberRoute: () => async (c: Parameters<MiddlewareHandler>[0], next: Parameters<MiddlewareHandler>[1]) => {
      c.set("organizationContext", { organization: { id: organizationId }, currentMember: { userId } })
      await next()
    },
    paramValidator: () => pass,
  },
})
mock.module(new URL("../src/features.ts", import.meta.url), { exports: { requireFeature: () => pass } })
mock.module(new URL("../src/observability/logger.ts", import.meta.url), { exports: { appLogger: { warn } } })
mock.module(new URL("../src/remote-sessions/chat-cell.ts", import.meta.url), { exports: { supportedPersistentModels, chatCellRequest: () => assert.fail("unexpected attachment request") } })
mock.module(new URL("../src/remote-sessions/cloud-catalog.ts", import.meta.url), { exports: { cloudChatCatalog: catalog, publicCatalogModel } })

const { registerCloudComposerRoutes } = await import("../src/routes/remote-sessions/cloud-composer.js")
const app = new Hono()
registerCloudComposerRoutes(app, async () => ({ hasAccess: true }))

test("returns the configured model and agents without a gateway model list for a direct model", async () => {
  catalog.mock.mockImplementationOnce(async () => ({ modelId: "provider/fixture", models: [] }))
  const response = await app.request(route)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get("Cache-Control"), "no-store")
  assert.deepEqual(await response.json(), { modelId: "provider/fixture", agents: ["build", "plan"] })
  assert.deepEqual(catalog.mock.calls[0]?.arguments, [{ organizationId, userId }])
  assert.equal(warn.mock.callCount(), 0)
})

test("returns the model list for a gateway model", async () => {
  const response = await app.request(route)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { modelId, agents: ["build", "plan"], models })
  assert.equal(warn.mock.callCount(), 0)
})

const unavailable = {
  error: "cloud_catalog_unavailable",
  message: "Couldn’t load the Cloud chat models. Try again.",
  retryable: true,
}

test("the public composer withdraws Persistent when current cell support is lost, retaining the ordinary model", async () => {
  const persistent = { pin: "clock:1:" + "a".repeat(64), variant: "ow_persist_" + "b".repeat(24) }
  const model = { id: modelId, name: "Astra", protocol: "openai-responses" }
  const row = { ...model, persistent }
  assert.equal(supportedPersistentModels.mock.callCount(), 0)
  for (const active of [true, false]) {
    catalog.mock.mockImplementationOnce(async () => ({ modelId, models: [row] }))
    supportedPersistentModels.mock.mockImplementationOnce(async () => new Set(active ? [modelId] : []))
    const response = await app.request(route)
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { modelId, agents: ["build", "plan"], models: [active ? row : model] })
  }
})

test("the public composer filters individual grants and never returns private behavior plans", async () => {
  const model = { id: modelId, name: "Team model", protocol: "openai-responses" }
  const pin = "team:2:" + "1".repeat(64)
  const choice = { pin, variant: "ow_behavior_" + "2".repeat(24), label: "Review", behaviorId: "review" }
  const other = { ...choice, variant: "ow_behavior_" + "3".repeat(24), label: "Other", behaviorId: "other" }
  const plan = { appendInstructions: "Private instruction" }
  const persistent = { pin: "clock:4:" + "4".repeat(64), variant: "ow_persist_" + "5".repeat(24) }
  const row = { ...model, behaviors: [{ ...choice, plan }, { ...other, plan }], persistent: { ...persistent, scheduled: plan } }
  catalog.mock.mockImplementationOnce(async () => ({ modelId, models: [row] }))
  supportedPersistentModels.mock.mockImplementationOnce(async () => new Set([modelId, modelId + ":" + choice.variant]))
  const response = await app.request(route)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { modelId, agents: ["build", "plan"], models: [{ ...model, persistent, behaviors: [choice] }] })
})

for (const { label, run, status, body } of [
  {
    label: "the member has no models",
    run: async () => { throw Object.assign(new Error("catalog detail"), { code: "no_models_available" }) },
    status: 409,
    body: {
      error: "no_models_available",
      message: "No models are available to you for Cloud chats. Ask an admin for model access.",
      retryable: false,
    },
  },
  {
    label: "the deployment has no configured model",
    run: async () => { throw Object.assign(new Error("catalog detail"), { code: "cloud_model_not_configured" }) },
    status: 503,
    body: {
      error: "cloud_model_not_configured",
      message: "Cloud chats have no model configured on this deployment.",
      retryable: false,
    },
  },
  {
    label: "the catalog is unavailable",
    run: async () => { throw Object.assign(new Error("catalog detail"), { code: "cloud_catalog_unavailable" }) },
    status: 503,
    body: unavailable,
  },
  {
    label: "the catalog throws an unexpected code",
    run: async () => { throw Object.assign(new Error("catalog detail"), { code: "unexpected_detail" }) },
    status: 503,
    body: unavailable,
  },
  {
    label: "the catalog throws without a code",
    run: async () => { throw new Error("no_models_available") },
    status: 503,
    body: unavailable,
  },
  {
    label: "the catalog fails the composer response schema",
    run: async () => ({ modelId, models: [] }),
    status: 503,
    body: unavailable,
  },
]) {
  test(`returns and logs ${body.error} when ${label}`, async () => {
    warn.mock.resetCalls()
    catalog.mock.mockImplementationOnce(run)
    const response = await app.request(route)
    assert.equal(response.status, status)
    assert.equal(response.headers.get("Cache-Control"), "no-store")
    assert.deepEqual(await response.json(), body)
    assert.deepEqual(warn.mock.calls.map(call => call.arguments), [[
      "cloud_chat_composer_failed", { route, error_code: body.error, organization_id: organizationId },
    ]])
  })
}
