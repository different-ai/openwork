import assert from "node:assert/strict"
import { after, test } from "node:test"
import { OrgSubscriptionTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import Stripe from "stripe"
import { bootDen, field, isRecord, list, summary } from "./harness.js"

const den = await bootDen({ env: { STRIPE_SECRET_KEY: "fixture", DEN_CORS_HANDLED_BY_EDGE: "false" } })
after(() => den.close())
const { db } = await import("../../src/db.js")

test("settings context preserves the caller's effective grants and skips all directory fields", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Owner"), "Settings")
  const member = await den.newMember(owner, orgId, "Member")
  await den.createTeam(owner, orgId, "Operations", [member.memberId])
  for (const actor of [owner, member]) {
    const read = den.as(actor, orgId)
    const full = await read("GET", "/v1/org")
    assert.equal(full.status, 200, summary(full))
    assert.ok(isRecord(full.body))
    const { members, teams, invitations, organization, ...context } = full.body
    assert.equal(list(members).length, 2)
    assert.equal(list(teams).length, 1)
    assert.ok(Array.isArray(invitations))
    assert.ok(isRecord(organization))
    const { owner: profile, ...identity } = organization
    assert.equal(field(profile, "memberId"), owner.memberId)
    assert.equal(field(context, "view"), undefined)
    assert.equal(field(context, "orgMode"), undefined)
    const compact = await read("GET", "/v1/org?view=settings")
    assert.equal(compact.status, 200, summary(compact))
    assert.deepEqual(compact.body, { ...context, organization: identity, view: "settings", orgMode: "multi_org", publicApiUrl: "http://127.0.0.1:8790" })
    assert.equal(compact.headers.get("cache-control"), "private, no-store")
    assert.equal((await read("GET", "/v1/org?view=other")).status, 400)
  }
  assert.equal((await den.request(null, "GET", "/v1/org?view=settings", { orgId })).status, 401)
  const outsider = await den.signUp("Outside member")
  assert.equal((await den.request(outsider.token, "GET", "/v1/org?view=settings", { orgId })).status, 404)
})

test("pinned organization updates never fall back to the preferred organization", async () => {
  const person = await den.signUp("Dual member")
  const a = await den.createOrg(person, "First")
  const b = await den.createOrg(person, "Second")
  const read = async (headers: Record<string, string> = {}) =>
    field((await den.request(person.token, "GET", "/v1/org", { headers })).body, "organization", "name")
  const update = (headers: Record<string, string>, name: string) =>
    den.request(person.token, "PATCH", "/v1/org", { headers, body: { name } })
  const current = "x-openwork-org-id"
  const legacy = "x-openwork-legacy-org-id"
  assert.equal(await read(), "Second")
  const saved = await update({ [current]: a.orgId, [legacy]: a.orgId }, "Renamed")
  assert.equal(saved.status, 200, summary(saved))
  assert.equal(await read({ [legacy]: a.orgId }), "Renamed")
  for (const headers of [
    { [current]: "invalid" },
    { [legacy]: "" },
    { [current]: "invalid", [legacy]: a.orgId },
    { [current]: a.orgId, [legacy]: b.orgId },
  ]) {
    const rejected = await update(headers, "Wrong organization")
    assert.equal(rejected.status, 400, summary(rejected))
  }
  assert.equal(await read({ [current]: a.orgId }), "Renamed")
  assert.equal(await read(), "Second")
})

test("opted-out billing summaries never create a portal session, even for the owner", async (t) => {
  const portalUrl = "https://billing.example.test/portal"
  const { orgId, owner } = await den.createOrg(await den.signUp("Billing owner"), "Subscriptions")
  const provider = new Stripe("fixture")
  const customers = Object.getPrototypeOf(provider.customers)
  const verify = t.mock.method(customers, "retrieve", async () => ({ metadata: { org_id: orgId } }))
  const search = t.mock.method(customers, "search", async () => ({ data: [] }))
  const create = t.mock.method(Object.getPrototypeOf(provider.billingPortal.sessions), "create", async () => ({ url: portalUrl }))
  const admin = await den.newMember(owner, orgId, "Billing viewer", "admin")
  const member = await den.newMember(owner, orgId, "No billing")
  const read = den.as(owner, orgId)
  assert.equal((await read("GET", "/v1/billing")).status, 200)
  assert.equal(create.mock.callCount(), 0)
  await db.insert(OrgSubscriptionTable).values({
    id: createDenTypeId("orgSubscription"), organization_id: normalizeDenTypeId("organization", orgId),
    type: "seat", status: "active", quantity: 3, stripe_customer_id: "fixture-customer",
    stripe_subscription_id: "fixture-subscription", created_at: new Date(),
  })
  const legacy = await read("GET", "/v1/billing")
  assert.equal(legacy.status, 200, summary(legacy))
  const stripe = field(legacy.body, "billing", "stripe")
  assert.ok(isRecord(stripe) && isRecord(stripe.web))
  assert.equal(stripe.portalUrl, portalUrl)
  assert.equal(stripe.web.portalUrl, portalUrl)
  assert.equal(create.mock.callCount(), 1)
  stripe.portalUrl = null
  stripe.web.portalUrl = null
  const path = "/v1/billing?includePortalUrl=false"
  const summaryOnly = await read("GET", path)
  assert.equal(summaryOnly.status, 200, summary(summaryOnly))
  assert.equal(create.mock.callCount(), 1)
  assert.equal(verify.mock.callCount(), 1)
  assert.equal(search.mock.callCount(), 0)
  assert.deepEqual(summaryOnly.body, legacy.body)
  assert.equal(summaryOnly.headers.get("cache-control"), "private, no-store")
  const viewer = den.as(admin, orgId)
  assert.equal((await viewer("GET", "/v1/billing?includePortalUrl=true")).status, 400)
  assert.deepEqual((await viewer("GET", "/v1/billing")).body, summaryOnly.body)
  assert.equal((await viewer("POST", "/v1/billing/stripe/portal")).status, 403)
  assert.equal((await den.as(member, orgId)("GET", path)).status, 403)
  assert.equal(create.mock.callCount(), 1)
  const explicit = await read("POST", "/v1/billing/stripe/portal")
  assert.equal(field(explicit.body, "url"), portalUrl, summary(explicit))
  assert.equal(create.mock.callCount(), 2)
})

test("split-origin permissions preflight allows the full capability set on approved origins only", async () => {
  const capabilities = ["x-openwork-mcp-skill-permissions", "x-openwork-private-value-permissions", "x-openwork-private-value-layers"]
  const options = (origin: string) => den.app.request("http://127.0.0.1:8790/v1/agent-permissions/everyone", {
    method: "OPTIONS",
    headers: { origin, "access-control-request-method": "PUT", "access-control-request-headers": capabilities.join(", ") },
  })
  const approved = "http://localhost:3005"
  const response = await options(approved)
  assert.equal(response.status, 204)
  assert.equal(response.headers.get("access-control-allow-origin"), approved)
  const allowed = response.headers.get("access-control-allow-headers")?.toLowerCase().split(/,\s*/)
  for (const header of capabilities) assert.ok(allowed?.includes(header), header)
  assert.equal((await options("https://unapproved.example.test")).headers.get("access-control-allow-origin"), null)
})
