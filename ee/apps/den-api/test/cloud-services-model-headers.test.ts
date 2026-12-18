import assert from "node:assert/strict"
import { mock, test } from "node:test"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { Hono } from "hono"
import { z } from "zod"

const prefix = "/v1/internal/cloud-chats"
const actor = {
  organizationId: createDenTypeId("organization"),
  userId: createDenTypeId("user"),
  memberId: createDenTypeId("member"),
}
const unused = () => assert.fail("Unexpected Cloud service call")
const beta = "interleaved-thinking-2025-05-14,thinking-binding-controls-2026-08-01"
const received: { path: string; headers: Record<string, string> }[] = []

mock.module(new URL("../src/observability/logger.ts", import.meta.url), { exports: { appLogger: { warn: () => {} } } })
mock.module(new URL("../src/remote-sessions/cloud-actor.ts", import.meta.url), {
  exports: { authorizeCloudActor: async () => ({ actor }) },
})
mock.module(new URL("../src/audit/request-capture.ts", import.meta.url), {
  exports: { attributeAuditRequest: async () => ({ ok: true }), auditServiceAttribution: () => ({}) },
})
mock.module(new URL("../src/computers/cloud-chat-dispatch.ts", import.meta.url), {
  exports: { ChatComputerFailure: Error, cloudChatComputerCallSchema: z.never(), dispatchChatComputer: unused, listChatComputers: unused },
})
mock.module(new URL("../src/computers/managed-sandbox.ts", import.meta.url), { exports: { ManagedSandboxFailure: Error } })
mock.module(new URL("../src/remote-sessions/cloud-catalog.ts", import.meta.url), { exports: { cloudChatCatalog: unused } })
mock.module(new URL("../src/remote-sessions/cloud-context.ts", import.meta.url), { exports: { cloudChatContext: unused } })
mock.module(new URL("../src/remote-sessions/cloud-gateway-token.ts", import.meta.url), { exports: { issueCloudChatGatewayToken: unused } })
mock.module(new URL("../src/remote-sessions/cloud-model.ts", import.meta.url), {
  exports: {
    proxyChatModel: async (_actor: unknown, request: Request) => {
      received.push({ path: new URL(request.url).pathname.slice(prefix.length), headers: Object.fromEntries(request.headers) })
      return Response.json({ ok: true })
    },
  },
})
for (const [file, name] of [["cloud-mcp", "cloudChatMcp"], ["cloud-skills", "cloudChatSkills"], ["work-signal", "signalCloudChatChanged"]]) {
  mock.module(new URL(`../src/remote-sessions/${file}.ts`, import.meta.url), { exports: { [name]: unused } })
}

const { registerCloudServices } = await import("../src/routes/remote-sessions/cloud-services.js")
const app = new Hono()
registerCloudServices(app)

async function post(path: string, headers: Record<string, string>) {
  received.length = 0
  const response = await app.request(`${prefix}${path}`, {
    method: "POST", body: "{}",
    headers: { "content-type": "application/json", accept: "text/event-stream", authorization: "Bearer fixture-service-token", cookie: "fixture=1", ...headers },
  })
  assert.equal(response.status, 200)
  assert.equal(received.length, 1)
  return received[0].headers
}

test("the Messages route hands the engine's Claude beta list to the model proxy", async () => {
  const headers = await post("/messages", { "anthropic-beta": beta })
  assert.deepEqual(headers, { accept: "text/event-stream", "anthropic-beta": beta, "content-type": "application/json" })
})

test("the Messages route drops a beta list that is not a plain list of names", async () => {
  for (const value of ["", "a b", "one;two", "name=value", `${"a".repeat(1025)}`, "ok,\r\nx-injected: 1".replace(/[\r\n]/g, " ")]) {
    const headers = await post("/messages", { "anthropic-beta": value })
    assert.deepEqual(headers, { accept: "text/event-stream", "content-type": "application/json" }, JSON.stringify(value.slice(0, 20)))
  }
})

test("other model routes never receive a Claude beta list or service credentials", async () => {
  for (const path of ["/chat/completions", "/responses", "/generate"]) {
    const headers = await post(path, { "anthropic-beta": beta })
    assert.deepEqual(headers, { accept: "text/event-stream", "content-type": "application/json" }, path)
  }
})
