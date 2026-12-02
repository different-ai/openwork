import assert from "node:assert/strict"
import test from "node:test"
import { Hono } from "hono"
import { inferenceAccessLogger } from "./inference-reporting.js"
import { requestOutcome } from "./request-outcome.js"
import { inferenceAuth } from "./middleware/inference-auth.js"

function gateway() {
  const app = new Hono()
  app.use("*", inferenceAccessLogger)
  return app
}

test("gateway correlates auth failures and unmatched requests without logging raw paths", async (t) => {
  const logs: Record<string, unknown>[] = []
  t.mock.method(console, "log", (line: string) => logs.push(JSON.parse(line)))
  const app = gateway()
  app.use("/api/v1/*", inferenceAuth({ findActiveInferenceKey: async () => null }))
  app.post("/api/v1/providers/:inferenceProviderId/*", (c) => c.body(null))
  app.post("/api/v1/cursor/responses", (c) => c.body(null))
  app.all("/api/v1/cursor/*", (c) => c.notFound())
  app.all("/api/v1/*", (c) => c.notFound())
  for (const route of ["/api/v1/providers/private-provider/sensitive-path?private=value", "/api/v1/cursor/responses", "/private-path"]) {
    const res = await app.request(route, { method: "POST", headers: { "x-openwork-request-id": "not-trusted" } })
    const id = res.headers.get("x-openwork-request-id")
    assert.match(id ?? "", /^[a-f\d]{12}4[a-f\d]{3}[89ab][a-f\d]{15}$/)
    assert.equal(logs.at(-1)?.request_id, id)
    assert.equal(logs.at(-1)?.attempt_id, id)
    assert.doesNotMatch(JSON.stringify(logs.at(-1)), /private-provider|sensitive-path|private-path|private=value/)
  }
  assert.deepEqual(logs.map((log) => [log.http_route, log.http_status_code]), [
    ["/api/v1/providers/:inferenceProviderId/*", 401], ["/api/v1/cursor/responses", 401], ["unmatched", 404],
  ])
})

test("gateway records late stream error and disconnect separately from HTTP 200", async (t) => {
  const logs: Record<string, unknown>[] = []
  t.mock.method(console, "log", (line: string) => logs.push(JSON.parse(line)))
  const app = gateway()
  app.post("/api/v1/chat/completions", (c) => {
    const state = requestOutcome(c.req.raw)
    state.protocol = "openai_chat"
    state.modelFamily = "gpt"
    state.routeFamily = "openwork_openrouter"
    state.upstreamStatus = 200
    return c.body(new ReadableStream({
      pull(controller) {
        state.outcome = "upstream_error"
        state.errorCode = "arbitrary untrusted provider error text"
        controller.enqueue(new TextEncoder().encode("data: {}\n\n"))
        controller.close()
      },
    }, { highWaterMark: 0 }), 200, { "content-type": "text/event-stream" })
  })
  app.all("/api/v1/*", (c) => c.notFound())
  const failed = await app.request("/api/v1/chat/completions", { method: "POST" })
  assert.equal(logs.length, 0)
  assert.equal(await failed.text(), "data: {}\n\n")
  const gone = await app.request("/api/v1/chat/completions", { method: "POST" })
  await gone.body?.cancel()
  assert.deepEqual(logs.map((log) => [log.http_route, log.http_status_code, log.final_outcome, log.reason, log.responsible]), [
    ["/api/v1/chat/completions", 200, "upstream_error", "upstream_stream_error", "provider"],
    ["/api/v1/chat/completions", 200, "client_aborted", "client_disconnected", "user_action"],
  ])
  assert.doesNotMatch(JSON.stringify(logs), /untrusted/)
})
