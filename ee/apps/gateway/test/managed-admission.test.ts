import assert from "node:assert/strict"
import { test } from "node:test"
import { Hono } from "hono"
import { createProviderCatalog } from "@openwork-ee/gateway-catalog"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import type { ManagedAdmissionFacts, ManagedAdmissionPolicy } from "../src/admission.js"
import type { GatewayRequestLogRow } from "../src/request-log.js"

process.env.DATABASE_URL ??= "mysql://fixture:fixture@127.0.0.1:1/fixture"
process.env.DEN_DB_ENCRYPTION_KEY ??= "fixture-encryption-key-0000000000000000"
const { registerProxyRoutes } = await import("../src/proxy.js")
const now = new Date()
const organizationId = createDenTypeId("organization")
const orgMembershipId = createDenTypeId("member")
const model = "z-ai/glm-5.2"
const timestamps = { created_at: now, updated_at: now, revoked_at: null, status: "active" as const, key_prefix: null }
const key = {
  ...timestamps, id: createDenTypeId("inferenceKey"), organization_id: organizationId, org_membership_id: orgMembershipId,
  key_hash: "fixture", name: null, encrypted_key: null,
}
const provider = {
  ...timestamps, id: createDenTypeId("inferenceOrgProviderKey"), organization_id: organizationId, provider: "openrouter",
  external_key_hash: null, external_workspace_id: null, encrypted_api_key: "fixture",
}

function managed(evaluate?: ManagedAdmissionPolicy["evaluate"]) {
  const api = new Hono()
  const events: string[] = []
  const logs: GatewayRequestLogRow[] = []
  const state = { revoked: false, changed: false, exhausted: false, offline: false, disabled: false, suspended: false }
  registerProxyRoutes(api, {
    fundedModelGuard: async () => state.suspended ? Response.json({ error: "suspended" }, { status: 403 }) : null,
    findActiveInferenceKey: async (_, options) => {
      if (!options?.primary) return key
      events.push("primary")
      if (state.offline) throw new Error("private lookup error")
      if (state.changed) return { ...key, org_membership_id: createDenTypeId("member") }
      return state.revoked ? null : key
    },
    assertOrganizationManagedModelsAllowed: async () => {
      if (state.disabled) throw new Error("private organization error")
    },
    getOpenRouterProviderKey: async () => { events.push("credential"); return provider },
    ensureUsableBuckets: async () => {
      events.push("allowance")
      return state.exhausted
        ? { ok: false, limitedBy: "inference_metadata", windowType: "monthly", bucketIds: {}, bucketLimits: {} }
        : { ok: true, admittedAt: now, bucketIds: {}, bucketLimits: {} }
    },
    loadOrganization: async () => ({ id: organizationId, metadata: { inference: { enabled: true } } }),
    reporter: { request: () => {}, handledError: () => {} },
    insertRequestLog: async () => { events.push("log") },
    updateRequestLog: async row => { logs.push(row); return true },
    fetch: async (_, init) => {
      events.push("send")
      const body = JSON.parse(String(init?.body))
      assert.equal(body.model, model)
      assert.equal(body.user, orgMembershipId)
      assert.equal(body.trace.usage_started_at, now.toISOString())
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer fixture")
      return Response.json({ choices: [{ index: 0, message: { content: "ok" }, finish_reason: "stop" }] })
    },
    gateway: { catalog: createProviderCatalog({}) },
    managedAdmissionPolicies: evaluate ? [{ version: 1, id: "project", evaluate }] : [],
  })
  const post = (stream: unknown = false, signal?: AbortSignal) => api.request("/api/v1/chat/completions", {
    method: "POST", headers: { authorization: "Bearer ow_inf_fixture", "content-type": "application/json" },
    body: JSON.stringify({ model: `openwork/${model}`, stream, messages: [{ role: "user", content: "private text" }] }), signal,
  })
  return { post, events, logs, state }
}

test("managed denial stops before allowance, credentials and dispatch", async () => {
  const seen: ManagedAdmissionFacts[] = []
  const app = managed(facts => { seen.push(facts); return "deny" })
  const response = await app.post(true)
  assert.equal(response.status, 403)
  assert.equal((await response.json()).error.code, "openwork_gateway_admission_denied")
  assert.deepEqual(app.events, ["log"])
  assert.ok(Object.isFrozen(seen[0]))
  assert.deepEqual(seen, [{ organizationId, orgMembershipId, modelId: model, upstreamModel: model, stream: true }])
  assert.deepEqual(app.logs.map(row => [row.outcome, row.error_code]), [["rejected", "openwork_gateway_admission_denied"]])
})

test("a pass preserves routing and metering, without extra lookups when no policy is installed", async () => {
  const plain = managed()
  assert.equal((await plain.post()).status, 200)
  assert.deepEqual(plain.events, ["log", "allowance", "credential", "send"])
  const app = managed(() => { app.events.push("policy"); return "pass" })
  assert.equal((await app.post()).status, 200)
  assert.deepEqual(app.events, ["log", "policy", "primary", "allowance", "credential", "policy", "primary", "send"])
  assert.deepEqual(app.logs.map(row => [row.outcome, row.requested_model]), [["ok", model]])
})

test("ask, policy failure and a non-boolean stream flag fail closed", async () => {
  const ask = managed(() => "ask")
  assert.equal((await (await ask.post()).json()).error.code, "openwork_gateway_approval_required")
  const broken = managed(() => { throw new Error("private policy error") })
  const failed = await broken.post()
  assert.equal(failed.status, 403)
  assert.doesNotMatch(await failed.text(), /private/)
  const ambiguous = managed(() => "pass")
  assert.equal((await ambiguous.post("true")).status, 400)
  for (const app of [ask, broken, ambiguous]) assert.deepEqual(app.events, ["log"])
})

for (const change of ["revoked", "changed", "offline", "disabled", "suspended", "deny"] as const) {
  test(`before dispatch the host catches a late change: ${change}`, async () => {
    let evaluations = 0
    const app = managed(() => {
      if (++evaluations === 2) {
        if (change === "deny") return "deny"
        app.state[change] = true
      }
      return "pass"
    })
    const response = await app.post(change === "deny")
    assert.equal(evaluations, 2)
    assert.equal(response.status, change === "offline" || change === "disabled" ? 503 : 403)
    assert.doesNotMatch(await response.text(), /private/)
    assert.ok(app.events.includes("credential"))
    assert.ok(!app.events.includes("send"))
    assert.deepEqual(app.logs.map(row => row.outcome), ["rejected"])
  })
}

test("cancellation during policy evaluation and an exhausted allowance cannot dispatch", async () => {
  const abort = new AbortController()
  const app = managed(() => { abort.abort(); return "pass" })
  assert.equal((await app.post(false, abort.signal)).status, 403)
  assert.deepEqual(app.events, ["log"])
  const limited = managed(() => "pass")
  limited.state.exhausted = true
  assert.equal((await limited.post()).status, 429)
  assert.deepEqual(limited.events, ["log", "primary", "allowance"])
})
