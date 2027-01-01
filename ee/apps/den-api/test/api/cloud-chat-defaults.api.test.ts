import assert from "node:assert/strict"
import { test } from "node:test"
import { createGatewayModelAlias } from "@openwork-ee/gateway-catalog"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, list, startFakeHttpServer, summary, text, type Call } from "./harness.js"
import { gatewayFixtureEnv, grantGatewayModels, stubPublicModelCatalog } from "./gateway-fixture.js"

test("Cloud resolves the member's defaults and validates explicit choices before creating a chat", async t => {
  t.after(stubPublicModelCatalog())
  const ids: string[] = []
  const created: string[] = []
  let reads = 0
  const cell = await startFakeHttpServer((request, raw, response) => {
    response.setHeader("content-type", "application/json")
    if (request.method === "GET" && request.url === "/api/model") {
      reads++
      response.end(JSON.stringify({ data: ids.map(id => ({ providerID: "openwork", id })) }))
    } else if (request.method === "POST" && request.url === "/api/session") {
      const data = JSON.parse(raw)
      assert.equal(data.model.providerID, "openwork")
      created.push(data.model.id)
      response.end(JSON.stringify({ data }))
    } else {
      response.writeHead(404).end("{}")
    }
  })
  t.after(() => cell.close())
  const missing = createGatewayModelAlias({
    modelGroupId: createDenTypeId("gatewayModelGroup"), gatewayProviderModelId: createDenTypeId("inferenceProviderModel"),
    credentialSetId: createDenTypeId("gatewayCredentialSet"),
  })
  const den = await bootDen({ env: {
    ...gatewayFixtureEnv, DEN_DEPLOYMENT: "cloud", OPENWORK_CHAT_MODEL_ID: missing,
    OPENWORK_CHAT_CELL_URL: cell.url, OPENWORK_CHAT_CELL_TOKEN: "chat-cell-fixture", OPENWORK_CHAT_DEN_TOKEN: "chat-den-fixture",
  } })
  t.after(() => den.close())
  const { orgId, owner } = await den.createOrg(await den.signUp("Admin"), "Cloud models")
  const member = await den.newMember(owner, orgId, "Member")
  const admin = den.as(owner, orgId)
  const me = den.as(member, orgId)
  const ok = (result: Call) => {
    assert.equal(result.status, 200, summary(result))
    return result.body
  }
  ok(await den.setFeature(orgId, "cloudChats", true))
  ok(await den.asPlatformAdmin("PUT", `/v1/admin/organizations/${orgId}/openwork-web-access`, {
    enabled: true, reason: "Check Cloud model selection",
  }))
  ok(await admin("POST", `/v1/members/${member.memberId}/openwork-web`, { enabled: true }))
  const upstream = "gpt-6-luna"
  const first = (await grantGatewayModels(den, owner, orgId, [owner, member]))[upstream]
  const second = (await grantGatewayModels(den, owner, orgId, [owner, member]))[upstream]
  const privateModel = (await grantGatewayModels(den, owner, orgId, [owner]))[upstream]
  ids.push(first, second, privateModel)
  const path = "/v1/cloud/chats"
  const composer = async (call = me) => ok(await call("GET", `${path}/composer`))
  const legacy = await composer()
  assert.equal(field(legacy, "start"), undefined)
  assert.ok(list(field(legacy, "models")).every(model => model.providerName === undefined))
  ok(await den.setFeature(orgId, "chatModelDefaults", true))
  const options = list(field(await composer(), "models"))
  assert.deepEqual(options.map(item => item.id).sort(), [first, second].sort())
  assert.equal(new Set(options.map(item => item.providerName)).size, 2)
  const choice = (id: string, models = options) => ({
    providerId: text(models.find(item => item.id === id)?.gatewayProviderId, "provider instance"), modelId: upstream,
  })
  const everyone = "/v1/org/default-model/everyone"
  ok(await admin("PUT", everyone, { model: choice(first), locked: false }))
  ok(await me("PUT", "/v1/me/chat-model", { model: { ...choice(second), modelId: second } }))
  assert.equal(field(await composer(), "modelId"), second)
  assert.equal(field(await composer(admin), "modelId"), first)
  let number = 0
  const create = (modelId?: string) => me("POST", path, {
    sessionId: `ses_${(++number).toString(16).padStart(32, "0")}`, title: "New chat", ...(modelId ? { modelId } : {}),
  })
  ok(await create())
  ok(await admin("PUT", everyone, { model: choice(first), locked: true }))
  const locked = await composer()
  assert.deepEqual(field(locked, "start"), { source: "organization", locked: true })
  assert.equal(field(locked, "modelId"), first)
  ok(await create())
  ok(await create(second))
  const inaccessible = choice(privateModel, list(field(await composer(admin), "models")))
  ok(await admin("PUT", everyone, { model: inaccessible, locked: true }))
  assert.deepEqual(field(await composer(), "start"), { source: "organization", locked: true, unavailable: true })
  for (const result of [await create(), await create(privateModel), await create(missing)]) {
    assert.equal(result.status, 409, summary(result))
    assert.equal(field(result.body, "error"), "model_not_available")
  }
  ok(await create(first))
  assert.equal(reads, 4)
  assert.deepEqual(created, [second, first, second, first])
  ok(await admin("PUT", everyone, { model: inaccessible, locked: false }))
  assert.equal(field(await composer(), "modelId"), second)
  assert.equal(field(await composer(), "start", "source"), "personal")
  const { readPersonalChatModel } = await import("../../src/default-model.js")
  const preference = () => readPersonalChatModel(normalizeDenTypeId("organization", orgId), normalizeDenTypeId("member", member.memberId))
  assert.equal((await preference())?.modelId, second)
  assert.equal((await admin("DELETE", `/v1/members/${member.memberId}`)).status, 204)
  assert.equal(await preference(), null)
})
