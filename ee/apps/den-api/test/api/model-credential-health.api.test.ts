import assert from "node:assert/strict"
import { after, test } from "node:test"
import { Hono } from "hono"
import { eq } from "@openwork-ee/den-db/drizzle"
import { GatewayProviderCredentialTable as credentials } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { parseGatewayModelAlias } from "@openwork-ee/gateway-catalog"
import type { InferenceEnv } from "../../../gateway/src/proxy.js"
import type { Observation } from "../../../gateway/src/credential-health.js"
import { bootDen, field, list, summary, text } from "./harness.js"
import { gatewayFixtureEnv, grantGatewayModels, memberGatewayKey, stubPublicModelCatalog } from "./gateway-fixture.js"

const restoreCatalog = stubPublicModelCatalog()
const den = await bootDen({ env: gatewayFixtureEnv })
const { db } = await import("../../src/db.js")
const { registerGatewayRoutes } = await import("../../../gateway/src/gateway.js")
const { observeCredential } = await import("../../../gateway/src/credential-health.js")
const { gatewayAuth } = await import("../../../gateway/src/middleware/gateway-auth.js")
const { findActiveGatewayKey } = await import("../../../gateway/src/keys.js")
const { loadOrganizationFromDb, orgContext } = await import("../../../gateway/src/middleware/org-context.js")
const { gatewayHealthWatch } = await import("../../src/llm/credential-health-watch.js")
after(async () => {
  restoreCatalog()
  const { client } = await import("../../../gateway/src/db.js")
  if ("end" in client) await client.end()
  await den.close()
})

test("Gateway refusal reaches Den and a second member, without a probe, access changes or stale writes after rotation", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Health owner"), "Health workspace")
  const colleague = await den.newMember(owner, orgId, "Colleague")
  const call = den.as(owner, orgId)
  const other = den.as(colleague, orgId)
  const alias = (await grantGatewayModels(den, owner, orgId, [owner, colleague]))["gpt-6-luna"]
  const independent = (await grantGatewayModels(den, owner, orgId, [owner], ["gpt-fixture-other"]))["gpt-fixture-other"]
  const selection = parseGatewayModelAlias(alias)
  assert.ok(selection)
  const key = await memberGatewayKey(orgId, owner)
  const current = async () => {
    const [row] = await db.$primary.select().from(credentials).where(eq(credentials.credential_set_id, selection.credentialSetId))
    assert.ok(row)
    return row
  }
  const row = await current()
  const providerId = row.gateway_provider_id
  const model = { providerId, modelId: alias }
  const path = `/v1/inference-providers/${providerId}`
  const setPath = `${path}/credential-sets/${selection.credentialSetId}`
  const revision = async () => {
    const result = await other("GET", "/v1/inference-providers/inventory/revision")
    assert.equal(result.status, 200, summary(result))
    return text(field(result.body, "revision"), "revision")
  }
  const usable = async (viewer: typeof call, id: string) => {
    const result = await viewer("GET", "/v1/inference-providers?scope=usable")
    assert.equal(result.status, 200, summary(result))
    const provider = list(field(result.body, "inferenceProviders")).find(p => list(p.models).some(m => m.id === id))
    assert.ok(provider)
    assert.equal(provider.credentialStatus, "ready")
    assert.doesNotMatch(JSON.stringify(provider), /fixture-openai-private-key|secretRevision|health_observed_at/)
    return list(provider.models).find(m => m.id === id)
  }
  let upstreamCalls = 0
  const failure = () => Response.json({ error: { code: "invalid_api_key", message: "private upstream text" } }, { status: 401 })
  let upstream: () => Response | Promise<Response> = failure
  const gateway = new Hono<InferenceEnv>()
  gateway.use("*", gatewayAuth({ findActiveGatewayKey }), orgContext({ loadOrganization: loadOrganizationFromDb }))
  const cleared = Promise.withResolvers<void>()
  registerGatewayRoutes(gateway, {
    fetch: async () => { upstreamCalls++; return upstream() },
    insertRequestLog: async () => {}, updateRequestLog: async () => true,
    reporter: { request() {}, handledError() {} },
    observeCredential: async input => {
      const accepted = await observeCredential(input)
      if (input.problem === null) cleared.resolve()
      return accepted
    },
  })
  const send = () => gateway.request("/api/v1/chat/completions", {
    method: "POST", headers: { authorization: "Bearer " + key, "content-type": "application/json" },
    body: JSON.stringify({ model: alias, messages: [{ role: "user", content: "Say OK" }] }),
  })
  assert.equal(upstreamCalls, 0)
  assert.equal((await (await send()).json()).error.code, "provider_authentication_failed")
  assert.equal((await current()).health_problem, null)
  assert.equal((await den.setFeature(orgId, "modelCredentialHealth", true)).status, 200)
  assert.equal((await den.setFeature(orgId, "chatModelDefaults", true)).status, 200)
  const saved = await other("PUT", "/v1/me/chat-model", { model })
  assert.equal(saved.status, 200, summary(saved))
  const initial = await revision()
  const events = await den.app.request("/v1/inference-providers/inventory/events", {
    headers: { authorization: `Bearer ${colleague.token}`, "x-openwork-org-id": orgId },
  })
  assert.equal(events.status, 200)
  const reader = events.body?.getReader()
  assert.ok(reader)
  const nextRevision = async () => {
    const chunk = await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Inventory event did not arrive")), 4000).unref()),
    ])
    const data = new TextDecoder().decode(chunk.value)
    assert.match(data, /^event: inventory\.changed\ndata: \{"revision":"[a-f0-9]{64}"\}\n\n$/)
    return JSON.parse(data.split("data: ")[1]).revision
  }
  let changes = 0
  const snapshot = new Map([[row.id, row.health_problem]])
  const stop = gatewayHealthWatch.subscribe({ snapshot: () => snapshot, changed: () => { changes++ } })
  try {
    assert.equal(await nextRevision(), initial)
    await gatewayHealthWatch.check()
    assert.equal(changes, 0)
    assert.equal(upstreamCalls, 1)
    const result = await send()
    assert.equal(result.status, 401)
    const refusal = await result.json()
    assert.equal(refusal.error.code, "openwork_gateway_key_rejected")
    assert.doesNotMatch(JSON.stringify(refusal), /private upstream text/)
    await gatewayHealthWatch.check()
    assert.ok(changes > 0)
    const event = await nextRevision()
    assert.notEqual(event, initial)
    assert.equal(event, await revision())
  } finally { stop(); await reader.cancel() }
  assert.equal((await current()).health_problem, "key_rejected")
  assert.equal((await current()).updated_at.getTime(), row.updated_at.getTime())
  assert.notEqual(await revision(), initial)
  assert.equal((await usable(call, independent))?.problem, undefined)
  assert.equal((await usable(other, alias))?.problem, "key_rejected")
  assert.equal((await other("PUT", "/v1/me/chat-model", { model })).status, 400)
  const config = await other("GET", "/v1/me/desktop-config")
  assert.equal(field(config.body, "chatModelDefaults", "skipped"), "personal")
  assert.deepEqual(field(config.body, "chatModelDefaults", "personal"), model)
  assert.equal(upstreamCalls, 2)
  upstream = () => Response.json({
    choices: [{ message: { role: "assistant", content: "OK" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 },
  })
  const recovery = await send()
  assert.equal(recovery.status, 200)
  await recovery.text()
  await Promise.race([cleared.promise, new Promise((_, reject) => setTimeout(() => reject(new Error("No verified success")), 4000).unref())])
  assert.equal(await revision(), initial)
  assert.equal((await usable(other, alias))?.problem, undefined)
  upstream = failure
  await (await send()).text()
  const before = field((await call("GET", path)).body, "inferenceProvider")
  assert.equal(list(field(before, "credentialSets")).find(set => set.id === selection.credentialSetId)?.problem, "key_rejected")
  const delayed = Promise.withResolvers<Response>()
  const begun = Promise.withResolvers<void>()
  upstream = () => { begun.resolve(); return delayed.promise }
  const pending = send()
  await begun.promise
  const body = { credential: { kind: "api_key", secret: "new-fixture-key" } }
  assert.equal((await other("PATCH", setPath, body)).status, 403)
  const replaced = await call("PATCH", setPath, body)
  assert.equal(replaced.status, 200, summary(replaced))
  delayed.resolve(failure())
  await (await pending).text()
  const after = field((await call("GET", path)).body, "inferenceProvider")
  for (const key of ["status", "modelGroups", "accessGrants", "modelIds", "pinnedModelIds"]) {
    assert.deepEqual(field(after, key), field(before, key), key)
  }
  assert.notEqual((await current()).secretRevision, row.secretRevision)
  assert.equal((await current()).health_problem, null)
  assert.equal((await usable(other, alias))?.problem, undefined)
  assert.equal(upstreamCalls, 5)
})

test("a member warning can only affect the current revision of that person's active credential", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Sign-in owner"), "Sign-in workspace")
  const member = await den.newMember(owner, orgId, "Second member")
  assert.equal((await den.setFeature(orgId, "modelCredentialHealth", true)).status, 200)
  const organizationId = normalizeDenTypeId("organization", orgId)
  const orgMembershipId = normalizeDenTypeId("member", member.memberId)
  const credentialId = createDenTypeId("inferenceProviderCredential")
  const setId = createDenTypeId("gatewayCredentialSet")
  const providerId = createDenTypeId("inferenceProvider")
  await db.insert(credentials).values({ id: credentialId, organization_id: organizationId, org_membership_id: orgMembershipId,
    credential_set_id: setId, gateway_provider_id: providerId, subject: orgMembershipId, kind: "oauth_google", secret: "{}", status: "active" })
  const problem = async () => (await db.$primary.select({ value: credentials.health_problem }).from(credentials).where(eq(credentials.id, credentialId)))[0].value
  const input: Observation = {
    identity: { kind: "gateway", keySource: "member", organizationId, orgMembershipId, gatewayKeyId: createDenTypeId("gatewayKey") },
    mode: "member", credentialId, providerId, setId, revision: null, startedAt: new Date(), problem: "sign_in_required",
  }
  for (const change of [
    { mode: "org" as const }, { revision: "other" }, { problem: "model_denied" as const },
    { providerId: createDenTypeId("inferenceProvider") }, { setId: createDenTypeId("gatewayCredentialSet") },
    { identity: { ...input.identity, orgMembershipId: normalizeDenTypeId("member", owner.memberId) } },
  ]) {
    await observeCredential({ ...input, ...change })
    assert.equal(await problem(), null)
  }
  await observeCredential(input)
  assert.equal(await problem(), "sign_in_required")
  await observeCredential({ ...input, problem: null, startedAt: new Date(input.startedAt.getTime() - 1) })
  assert.equal(await problem(), "sign_in_required")
  await observeCredential({ ...input, problem: null, startedAt: new Date(input.startedAt.getTime() + 1) })
  await observeCredential(input)
  assert.equal(await problem(), null)
})
