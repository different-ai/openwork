import assert from "node:assert/strict"
import { mock, test } from "node:test"
import { createGatewayModelAlias } from "@openwork-ee/gateway-catalog"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { Hono, type MiddlewareHandler } from "hono"
import { z } from "zod"
import * as cloudCatalog from "../src/remote-sessions/cloud-catalog.js"
import { createCloudAgentGatewayModelService, type CloudAgentGatewaySummary } from "../src/workbot/gateway-model.js"

const organizationId = createDenTypeId("organization")
const userId = createDenTypeId("user")
const memberId = createDenTypeId("member")
const actor = { organizationId, userId }
const internalPath = "/v1/internal/cloud-chats/catalog"
const composerPath = "/v1/cloud/chats/composer"
const gatewayBaseUrl = "https://gateway.example.com"
const pass: MiddlewareHandler = async (_c, next) => next()
const unused = () => assert.fail("Unexpected call outside the catalog routes")
const loadCatalog = mock.fn<typeof cloudCatalog.cloudChatCatalog>(unused)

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
mock.module(new URL("../src/observability/logger.ts", import.meta.url), { exports: { appLogger: { warn: mock.fn() } } })
mock.module(new URL("../src/remote-sessions/cloud-actor.ts", import.meta.url), {
  exports: { authorizeCloudActor: async () => ({ actor: { ...actor, memberId } }) },
})
mock.module(new URL("../src/audit/request-capture.ts", import.meta.url), {
  exports: { attributeAuditRequest: async () => ({ ok: true }), auditServiceAttribution: () => ({}) },
})
mock.module(new URL("../src/computers/cloud-chat-dispatch.ts", import.meta.url), {
  exports: { ChatComputerFailure: Error, cloudChatComputerCallSchema: z.never(), dispatchChatComputer: unused, listChatComputers: unused },
})
mock.module(new URL("../src/computers/managed-sandbox.ts", import.meta.url), { exports: { ManagedSandboxFailure: Error } })
for (const [file, name] of [
  ["chat-cell", "chatCellRequest"], ["cloud-context", "cloudChatContext"], ["cloud-mcp", "cloudChatMcp"],
  ["cloud-model", "proxyChatModel"], ["cloud-skills", "cloudChatSkills"], ["work-signal", "signalCloudChatChanged"],
]) {
  mock.module(new URL(`../src/remote-sessions/${file}.ts`, import.meta.url), { exports: { [name]: unused } })
}
mock.module(new URL("../src/remote-sessions/cloud-catalog.ts", import.meta.url), {
  exports: { ...cloudCatalog, cloudChatCatalog: loadCatalog },
})

const { registerCloudServices } = await import("../src/routes/remote-sessions/cloud-services.js")
const { registerCloudComposerRoutes } = await import("../src/routes/remote-sessions/cloud-composer.js")
const app = new Hono()
registerCloudServices(app)
registerCloudComposerRoutes(app, async () => ({ hasAccess: true }))

type ModelConfig = Record<string, unknown>
const defaultGroup = createDenTypeId("gatewayModelGroup")
function fixtureModel(name: string, modelGroupId = createDenTypeId("gatewayModelGroup"), config: ModelConfig = {}) {
  const gatewayProviderModelId = createDenTypeId("inferenceProviderModel")
  const credentialSetId = createDenTypeId("gatewayCredentialSet")
  return {
    id: createGatewayModelAlias({ modelGroupId, gatewayProviderModelId, credentialSetId }),
    name, modelGroupId, gatewayProviderModelId, credentialSetId, config, upstreamModelId: "fixture-upstream",
    modelGroupName: "Fixture models", credentialSetName: "Fixture credentials",
  }
}
const configured = fixtureModel("Configured model", defaultGroup)

function fixture(configuredId: string | undefined, models: ReturnType<typeof fixtureModel>[], readFailure?: Error) {
  const provider: CloudAgentGatewaySummary = {
    id: createDenTypeId("gatewayProvider"), providerId: "litellm", status: "active",
    providerConfig: { npm: "@ai-sdk/openai-compatible" }, models,
  }
  const service = createCloudAgentGatewayModelService({
    snapshot: async ({ organizationId, userId }, options) => {
      assert.deepEqual({ organizationId, userId }, actor)
      assert.equal(options?.readOnly, true)
      if (readFailure) throw readFailure
      return { memberId, gatewayBaseUrl, summaries: [provider] }
    },
    memberKey: unused,
  })
  const configs = new Map(models.map(model => [model.gatewayProviderModelId, model.config]))
  return cloudCatalog.createCloudChatCatalog({
    configuredModelId: () => configuredId,
    gatewayModels: service.catalogModels,
    gatewayModelConfigs: async (_scope, ids) => new Map(ids.flatMap(id => {
      const config = configs.get(id)
      return config ? [[id, config]] : []
    })),
  })
}

async function responses(catalog: ReturnType<typeof fixture>) {
  loadCatalog.mock.mockImplementation(catalog)
  return Promise.all([internalPath, composerPath].map(async path => {
    const response = await app.request(path)
    return { path, status: response.status, body: await response.json() }
  }))
}

async function expectModels(catalog: ReturnType<typeof fixture>, modelId: string, modelIds: string[]) {
  const results = await responses(catalog)
  assert.deepEqual(results.map(({ path, status, body }) => ({
    path, status, modelId: body.modelId, modelIds: body.models?.map(({ id }: { id: string }) => id),
  })), [internalPath, composerPath].map(path => ({ path, status: 200, modelId, modelIds })))
}

async function expectOutage(catalog: ReturnType<typeof fixture>, status: number, error: string, retryable: boolean) {
  const results = await responses(catalog)
  assert.deepEqual(results.map(({ path, status, body }) => ({ path, status, error: body.error, retryable: body.retryable })),
    [internalPath, composerPath].map(path => ({ path, status, error, retryable })))
}

test("both Cloud catalog routes select the granted model in the configured group", async () => {
  const other = fixtureModel("A different group")
  const sameGroup = fixtureModel("B configured group", defaultGroup)
  await expectModels(fixture(configured.id, [other, sameGroup]), sameGroup.id, [other.id, sameGroup.id])
})

test("both Cloud catalog routes select the first granted model when all are in other groups", async () => {
  const first = fixtureModel("A different group")
  const second = fixtureModel("B different group")
  await expectModels(fixture(configured.id, [first, second]), first.id, [first.id, second.id])
})

test("both Cloud catalog routes return no_models_available when the member has no grants", async () => {
  await expectOutage(fixture(configured.id, []), 409, "no_models_available", false)
})

test("both Cloud catalog routes return a retryable outage when the gateway model read rejects", async () => {
  await expectOutage(fixture(configured.id, [], new Error("Fixture gateway read failure")), 503, "cloud_catalog_unavailable", true)
})

test("both Cloud catalog routes return a non-retryable outage for a missing or malformed deployment default", async () => {
  for (const configuredId of [undefined, "gwm_invalid"]) {
    await expectOutage(fixture(configuredId, [configured]), 503, "cloud_model_not_configured", false)
  }
})

test("malformed model metadata does not take down either Cloud catalog route", async () => {
  const broken = fixtureModel("Broken model", defaultGroup, {
    get limit(): never { throw new Error("Fixture metadata failure") },
  })
  const results = await responses(fixture(configured.id, [broken, configured]))
  assert.deepEqual(results.map(({ path, status, body }) => ({ path, status, modelId: body.modelId })),
    [internalPath, composerPath].map(path => ({ path, status: 200, modelId: configured.id })))
  for (const { path, body } of results) {
    assert.ok(body.models.some(({ id }: { id: string }) => id === configured.id), path)
    const row = body.models.find(({ id }: { id: string }) => id === broken.id)
    if (path === internalPath && row) assert.deepEqual(row.limit, { context: null, output: null })
  }
})

test("both Cloud catalog routes keep the exact configured default when granted", async () => {
  const other = fixtureModel("A different group")
  await expectModels(fixture(configured.id, [other, configured]), configured.id, [other.id, configured.id])
})
