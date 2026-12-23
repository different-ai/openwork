import assert from "node:assert/strict"
import { afterEach, beforeEach, mock, test } from "node:test"
import { z } from "zod"

process.env.DATABASE_URL ??= "mysql://test:test@127.0.0.1:3306/product_analytics_unit_test"
process.env.BETTER_AUTH_URL ??= "http://unit.test"
process.env.BETTER_AUTH_SECRET ??= "synthetic-product-analytics-unit-test-secret-000"
process.env.DEN_DB_ENCRYPTION_KEY ??= "synthetic-product-analytics-unit-test-encryption-key"
process.env.OPENWORK_DEV_MODE ??= "1"
process.env.POSTHOG_KEY = "phc_unit_test_key"
delete process.env.POSTHOG_HOST

const { env } = await import("../src/env.js")
const { captureConnectorAdded, captureProductEvent, connectorForAnalytics, inviteRoleForAnalytics } = await import("../src/product-analytics.js")
const { ALL_EXTERNAL_MCP_PRESETS } = await import("../src/capability-sources/external-mcp-presets.js")

const sentEventSchema = z.object({
  api_key: z.string(),
  event: z.string(),
  distinct_id: z.string(),
  uuid: z.string().optional(),
  timestamp: z.string().optional(),
  properties: z.record(z.string(), z.unknown()),
})

type SentEvent = { url: string; body: z.infer<typeof sentEventSchema> }

function collectSentEvents(status = 200) {
  const sent: SentEvent[] = []
  mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(input), body: sentEventSchema.parse(JSON.parse(String(init?.body))) })
    return new Response(null, { status })
  })
  return sent
}

async function settle() {
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))
}

const { processingPolicy } = await import("../src/restricted-processing.js")
let standard = true
beforeEach(() => {
  standard = true
  mock.method(processingPolicy, "standardProcessingAllowed", async () => standard)
})

test("restricted organization events never reach PostHog", async () => {
  standard = false
  const sent = collectSentEvents()
  captureProductEvent({ event: "den_checkout_started", organizationId: "org_unit", actor: { userId: "user_unit" }, properties: { type: "plan" } })
  await settle()
  assert.equal(sent.length, 0)
})

afterEach(() => {
  mock.restoreAll()
  env.posthog.apiKey = "phc_unit_test_key"
})

test("an event is sent to PostHog under the person's Den user id", async () => {
  const sent = collectSentEvents()
  captureProductEvent({
    event: "den_invite_sent",
    organizationId: "org_unit",
    actor: { userId: "user_unit" },
    properties: { role: "member", refreshed: false, delivery: "email" },
  })
  await settle()

  assert.equal(sent.length, 1)
  assert.equal(sent[0].url, "https://us.i.posthog.com/i/v0/e/")
  assert.deepEqual(sent[0].body, {
    api_key: "phc_unit_test_key",
    event: "den_invite_sent",
    distinct_id: "user_unit",
    properties: {
      role: "member",
      refreshed: false,
      delivery: "email",
      organization_id: "org_unit",
      source_app: "den-api",
      $geoip_disable: true,
    },
  })
})

test("nothing is sent when no PostHog key is configured", async () => {
  const sent = collectSentEvents()
  env.posthog.apiKey = undefined
  captureProductEvent({
    event: "den_skill_created",
    organizationId: "org_unit",
    actor: { userId: "user_unit" },
    properties: { source: "cloud" },
  })
  await settle()

  assert.equal(sent.length, 0)
})

test("an event with no known person is filed under the organization without a person profile", async () => {
  const sent = collectSentEvents()
  captureProductEvent({
    event: "den_subscription_started",
    organizationId: "org_unit",
    actor: { memberId: null },
    properties: { type: "seat" },
  })
  await settle()

  assert.equal(sent[0].body.distinct_id, "org_unit")
  assert.equal(sent[0].body.properties.$process_person_profile, false)
})

test("the same subscription reported twice carries one id and one time, so PostHog keeps one event", async () => {
  const sent = collectSentEvents()
  const startedAt = new Date("2026-11-20T10:00:00.000Z")
  for (let attempt = 0; attempt < 2; attempt += 1) {
    captureProductEvent({
      event: "den_subscription_started",
      organizationId: "org_unit",
      actor: { userId: "user_unit" },
      properties: { type: "seat" },
      dedupe: { key: "sub_unit_1", at: startedAt },
    })
  }
  captureProductEvent({
    event: "den_subscription_ended",
    organizationId: "org_unit",
    actor: { userId: "user_unit" },
    properties: { type: "seat", reason: "cancellation_requested" },
    dedupe: { key: "sub_unit_1", at: startedAt },
  })
  await settle()

  assert.equal(sent.length, 3)
  assert.match(sent[0].body.uuid ?? "", /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.equal(sent[0].body.uuid, sent[1].body.uuid)
  assert.equal(sent[0].body.timestamp, "2026-11-20T10:00:00.000Z")
  assert.notEqual(sent[2].body.uuid, sent[0].body.uuid)
})

test("a failed or rejected send never reaches the caller", async () => {
  collectSentEvents(500)
  captureProductEvent({ event: "den_checkout_started", organizationId: "org_unit", actor: { userId: "user_unit" }, properties: { type: "plan" } })
  await settle()

  mock.restoreAll()
  mock.method(processingPolicy, "standardProcessingAllowed", async () => true)
  mock.method(globalThis, "fetch", async () => {
    throw new Error("network down")
  })
  captureProductEvent({ event: "den_checkout_started", organizationId: "org_unit", actor: { userId: "user_unit" }, properties: { type: "plan" } })
  await settle()
})

test("a custom role is reported as custom, never by the name a person gave it", () => {
  assert.equal(inviteRoleForAnalytics("owner"), "owner")
  assert.equal(inviteRoleForAnalytics("member,admin"), "admin")
  assert.equal(inviteRoleForAnalytics("member"), "member")
  assert.equal(inviteRoleForAnalytics("Finance reviewers"), "custom")
})

test("a connector is reported by its catalog id, and anything a person typed in as custom", async () => {
  const preset = ALL_EXTERNAL_MCP_PRESETS[0]
  assert.ok(preset)
  assert.equal(connectorForAnalytics({ url: preset.url, kind: "external_mcp", nativeProviderKey: null }), preset.presetId)
  assert.equal(connectorForAnalytics({ url: "https://private-tools.internal.example/mcp", kind: "external_mcp", nativeProviderKey: null }), "custom")
  assert.equal(connectorForAnalytics({ url: "", kind: "native_provider", nativeProviderKey: "google-workspace" }), "google-workspace")

  const sent = collectSentEvents()
  captureConnectorAdded({
    connection: {
      organizationId: "org_unit",
      url: "https://private-tools.internal.example/mcp",
      kind: "external_mcp",
      nativeProviderKey: null,
      authType: "apikey",
      credentialMode: "shared",
    },
    userId: "user_unit",
    source: "direct",
  })
  await settle()

  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0].body.properties, {
    connector: "custom",
    auth_type: "apikey",
    credential_mode: "shared",
    source: "direct",
    organization_id: "org_unit",
    source_app: "den-api",
    $geoip_disable: true,
  })
  assert.equal(JSON.stringify(sent[0].body).includes("private-tools"), false)
})
