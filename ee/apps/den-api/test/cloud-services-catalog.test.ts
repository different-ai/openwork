import assert from "node:assert/strict"
import { mock, test } from "node:test"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { Hono } from "hono"
import { z } from "zod"
import type { CloudActor } from "../src/remote-sessions/cloud-actor.js"

const prefix = "/v1/internal/cloud-chats"
const actor = {
  organizationId: createDenTypeId("organization"),
  userId: createDenTypeId("user"),
  memberId: createDenTypeId("member"),
}
const unused = () => assert.fail("Unexpected Cloud service call")
const warn = mock.fn()
const catalog = { modelId: "fixture-model", models: [{ id: "fixture-model", name: "Fixture model", protocol: "openai" }] }
const loadCatalog = mock.fn(async (_actor: CloudActor) => catalog)
const privateDetail = "fixture private error detail"

mock.module(new URL("../src/observability/logger.ts", import.meta.url), { exports: { appLogger: { warn } } })
mock.module(new URL("../src/remote-sessions/cloud-actor.ts", import.meta.url), {
  exports: { authorizeCloudActor: async () => ({ actor }) },
})
mock.module(new URL("../src/audit/request-capture.ts", import.meta.url), {
  exports: { attributeAuditRequest: async () => ({ ok: true }), auditServiceAttribution: () => ({}) },
})
mock.module(new URL("../src/computers/cloud-chat-dispatch.ts", import.meta.url), {
  exports: {
    ChatComputerFailure: Error, cloudChatComputerCallSchema: z.never(), dispatchChatComputer: unused,
    listChatComputers: async () => { throw Object.assign(new Error(privateDetail), { code: "ER_CON_COUNT_ERROR" }) },
  },
})
mock.module(new URL("../src/computers/managed-sandbox.ts", import.meta.url), { exports: { ManagedSandboxFailure: Error } })
mock.module(new URL("../src/remote-sessions/cloud-catalog.ts", import.meta.url), { exports: { cloudChatCatalog: loadCatalog } })
mock.module(new URL("../src/remote-sessions/cloud-context.ts", import.meta.url), {
  exports: { cloudChatContext: async () => { throw Object.assign(new Error(privateDetail), { code: privateDetail }) } },
})
for (const [file, name] of [
  ["cloud-gateway-token", "issueCloudChatGatewayToken"],
  ["cloud-mcp", "cloudChatMcp"], ["cloud-model", "proxyChatModel"],
  ["cloud-skills", "cloudChatSkills"], ["work-signal", "signalCloudChatChanged"],
]) {
  mock.module(new URL(`../src/remote-sessions/${file}.ts`, import.meta.url), { exports: { [name]: unused } })
}

const { registerCloudServices } = await import("../src/routes/remote-sessions/cloud-services.js")
const app = new Hono()
registerCloudServices(app)

function expectWarning(route: string, errorCode: string) {
  assert.deepEqual(warn.mock.calls.map(call => call.arguments), [["cloud_chat_service_failed", {
    route: `${prefix}${route}`,
    error_code: errorCode,
    organization_id: actor.organizationId,
  }]])
}

test("internal catalog returns the catalog for the authorized actor", async () => {
  const response = await app.request(`${prefix}/catalog`)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get("cache-control"), "no-store")
  assert.deepEqual(await response.json(), catalog)
  assert.deepEqual(loadCatalog.mock.calls.map(call => call.arguments), [[actor]])
  assert.equal(warn.mock.callCount(), 0)
})

for (const { code, status, error, message, retryable } of [
  { code: "no_models_available", status: 409, error: "no_models_available", message: "No models are available to this member for Cloud chats.", retryable: false },
  { code: "cloud_model_not_configured", status: 503, error: "cloud_model_not_configured", message: "Cloud chats have no model configured on this deployment.", retryable: false },
  { code: "cloud_catalog_unavailable", status: 503, error: "cloud_catalog_unavailable", message: "Couldn’t load the Cloud chat models. Try again.", retryable: true },
  { code: undefined, status: 503, error: "cloud_catalog_unavailable", message: "Couldn’t load the Cloud chat models. Try again.", retryable: true },
]) {
  test(`internal catalog maps ${code ?? "an unexpected error"} without logging private details`, async () => {
    warn.mock.resetCalls()
    loadCatalog.mock.mockImplementationOnce(async () => { throw Object.assign(new Error(privateDetail), { code }) })
    const response = await app.request(`${prefix}/catalog`)
    assert.equal(response.status, status)
    assert.equal(response.headers.get("cache-control"), "no-store")
    assert.deepEqual(await response.json(), { error, message, retryable })
    expectWarning("/catalog", error)
  })
}

for (const [route, code] of [["/computers", "ER_CON_COUNT_ERROR"], ["/context", "cloud_chat_unavailable"]]) {
  test(`internal ${route} logs the failure without changing the response`, async () => {
    warn.mock.resetCalls()
    const response = await app.request(`${prefix}${route}`)
    assert.equal(response.status, 503)
    assert.deepEqual(await response.json(), { error: "cloud_chat_unavailable", message: "The Cloud chat service could not be reached." })
    expectWarning(route, code)
  })
}
