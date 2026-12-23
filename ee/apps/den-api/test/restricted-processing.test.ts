import assert from "node:assert/strict"
import test from "node:test"
import { evaluateManagedModelsPolicy, permitsGatewayRoute, permitsStandardProcessing, readHipaaMode } from "@openwork/types/den/managed-models-policy"

import { permitsRestrictedApiPath, permitsRestrictedUpstream } from "@openwork/types/den/managed-models-policy"

test("only the approved HTTPS provider origin is allowed", () => {
  const origin = "https://provider.example"
  assert.equal(permitsRestrictedUpstream(new URL(`${origin}/v1/chat`), origin), true)
  assert.equal(permitsRestrictedUpstream(new URL(origin), undefined), false)
  for (const other of ["http://provider.example", "https://provider.example.org", "https://provider.example:8443", "https://other@provider.example"]) {
    assert.equal(permitsRestrictedUpstream(new URL(other), origin), false)
  }
})

const id = "org_test"
test("dedicated process allows setup but rejects cloud execution and unknown routes", () => {
  assert.equal(permitsRestrictedApiPath("/v1/inference-providers", "POST"), false)
  assert.equal(permitsRestrictedApiPath("/v1/inference-providers/provider_test/connect", "GET"), true)
  for (const path of ["/health", "/v1/org", "/v1/admin/organizations/org_unit/hipaa", "/v1/admin/organizations/org_unit/capabilities", "/api/auth/get-session"]) assert.equal(permitsRestrictedApiPath(path), true, path)
  for (const path of ["/mcp/agent", "/v1/telemetry/ingest", "/v1/automations", "/v1/workbot", "/v1/cloud/chats", "/v1/cloud/artifacts", "/v1/computers", "/v1/remote-sessions", "/v1/unknown", "/v1/org/members/../workbot", "/v1/org/members/%2f"]) assert.equal(permitsRestrictedApiPath(path), false, path)
})
test("DPA does not force HIPAA or deny a customer's shared gateway key", () => {
  for (const meta of [null, {}, { hipaaMode: false }, { dpaSigned: true }]) {
    assert.equal(readHipaaMode(meta), false)
    assert.equal(permitsStandardProcessing(meta), true)
    assert.equal(permitsGatewayRoute(meta, id), true)
    assert.equal(permitsGatewayRoute(meta, id, id), false)
  }
  assert.equal(evaluateManagedModelsPolicy({ dpaSigned: true }).allowed, false)
  assert.equal(evaluateManagedModelsPolicy(null).allowed, true)
})
test("restricted keys require a deployment pinned to the authenticated organization", () => {
  for (const meta of [{ hipaaMode: true, dpaSigned: false }, '{"hipaaMode":true}']) {
    assert.equal(permitsStandardProcessing(meta), false)
    assert.equal(permitsGatewayRoute(meta, id), false)
    assert.equal(permitsGatewayRoute(meta, id, "org_other"), false)
    assert.equal(permitsGatewayRoute(meta, id, id), true)
    const decision = evaluateManagedModelsPolicy(meta)
    assert.ok(!decision.allowed)
    assert.equal(decision.code, "managed_models_disabled_for_hipaa")
  }
})
test("missing or malformed policy does not permit either route", () => {
  for (const meta of [undefined, [], 'bad', 'null', { hipaaMode: 'false' }, { hipaaMode: 1 }, { hipaaMode: null }]) {
    assert.throws(() => readHipaaMode(meta))
    assert.equal(permitsStandardProcessing(meta), false)
    assert.equal(permitsGatewayRoute(meta, id), false)
    assert.equal(permitsGatewayRoute(meta, id, id), false)
    assert.equal(evaluateManagedModelsPolicy(meta).allowed, false)
  }
})
