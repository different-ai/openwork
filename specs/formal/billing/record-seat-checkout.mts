// Run only against a disposable loopback MySQL instance. Stripe SDK traffic is redirected to a local fixture.
import assert from "node:assert/strict"
import { createHmac } from "node:crypto"
import { writeFileSync } from "node:fs"
import http from "node:http"
import https from "node:https"
import { bootDen, field, summary, text } from "../../../ee/apps/den-api/test/api/harness.ts"

const mysql = new URL(process.env.DEN_API_TEST_MYSQL_URL ?? "mysql://root:password@127.0.0.1:3306")
assert.equal(mysql.hostname, "127.0.0.1", "use disposable loopback MySQL only")
const signingSecret = "whsec_formal_fixture"
const seatPrice = "price_formal_fixture"
const session = {
  id: "cs_formal_fixture", mode: "setup", status: "complete", setup_intent: "seti_formal_fixture",
  customer: "cus_formal_fixture", metadata: { org_id: "", subscription_type: "seat" },
}
const subscription = {
  id: "sub_formal_fixture", object: "subscription", status: "active", customer: session.customer,
  metadata: session.metadata, items: { data: [{ id: "si_formal_fixture", quantity: 0, price: { id: seatPrice } }] },
  cancel_at_period_end: false,
}
const firstCheck = Promise.withResolvers<void>()
const secondCheck = Promise.withResolvers<void>()
const releaseSecond = Promise.withResolvers<void>()
const observations: object[] = [{ state: { invite: "absent", stripeCreated: [], denSubscription: "none" } }]
function record(action: string, parameter?: string, state?: object) {
  observations.push({ action, ...(parameter ? { params: [parameter] } : {}), ...(state ? { state } : {}) })
}
const created = new Map<string, string>()
const quantities: number[] = []
const keys: string[] = []
let checks = 0
let phase = "checkout"
function sendJson(res: http.ServerResponse, status: number, value: unknown) {
  const body = JSON.stringify(value)
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body), "request-id": "req_formal_fixture" }).end(body)
}
const fixture = http.createServer(async (req, res) => {
  try {
    let body = ""
    for await (const chunk of req) body += chunk
    const form = new URLSearchParams(body)
    let value: unknown
    if (req.method === "GET" && req.url === `/v1/setup_intents/${session.setup_intent}`) {
      const delivery = ++checks === 1 ? "webhook" : "sync"
      // This request only happens if the primary-row guard allowed creation.
      record("CheckTracked", delivery)
      if (delivery === "sync") {
        secondCheck.resolve()
        await releaseSecond.promise
      } else {
        firstCheck.resolve()
        await secondCheck.promise
      }
      value = { payment_method: "pm_formal_fixture" }
    } else if (req.method === "GET" && req.url === `/v1/checkout/sessions/${session.id}`) {
      value = session
    } else if (req.method === "POST" && req.url === "/v1/subscriptions") {
      const key = req.headers["idempotency-key"]
      assert.equal(key, `openwork-seat-subscription-${session.id}`)
      assert.equal(form.get("items[0][quantity]"), "0")
      assert.equal(form.get("metadata[org_id]"), session.metadata.org_id)
      keys.push(key as string)
      const delivery = keys.length === 1 ? "webhook" : "sync"
      if (!created.has(key as string)) created.set(key as string, delivery)
      record("StripeCreate", delivery, { stripeCreated: [...created.values()] })
      value = subscription // cache returns the original create response, not current quantity
    } else if (req.method === "POST" && req.url === `/v1/subscription_items/${subscription.items.data[0].id}`) {
      assert.equal(form.get("proration_behavior"), "create_prorations")
      const quantity = Number(form.get("quantity"))
      quantities.push(quantity)
      value = { ...subscription.items.data[0], quantity }
      const delivery = phase === "checkout" ? (keys.length === 1 ? "webhook" : "sync") : "member-hook"
      record("WriteStripeQuantity", delivery, { stripeQuantity: quantity })
    } else {
      throw new Error(`Unexpected fixture call: ${req.method} ${req.url}`)
    }
    sendJson(res, 200, value)
  } catch (error) {
    sendJson(res, 400, { error: { message: String(error) } })
  }
})
await new Promise<void>((resolve) => fixture.listen(0, "127.0.0.1", resolve))
const address = fixture.address()
assert(address && typeof address === "object")
const originalRequest = https.request
https.request = ((options: https.RequestOptions) => {
  assert.equal(options.host, "api.stripe.com", "unexpected outbound HTTPS in fixture")
  const request = http.request({ ...options, host: "127.0.0.1", port: address.port, agent: false })
  request.once("socket", (socket) => {
    if (socket.connecting) socket.once("connect", () => socket.emit("secureConnect"))
  })
  return request
}) as typeof https.request

try {
  const den = await bootDen({ env: { STRIPE_SECRET_KEY: "sk_test_formal_fixture", STRIPE_SEAT_PRICE_ID: seatPrice, STRIPE_WEBHOOK_SECRET: signingSecret } })
  try {
    const { handleStripeWebhook, syncSeatCheckoutSession } = await import("../../../ee/apps/den-api/src/stripe-billing.ts")
    const { countBillingUsers } = await import("../../../ee/apps/den-api/src/billing-users.ts")
    const { client } = await import("../../../ee/apps/den-api/src/db.ts")
    assert("getConnection" in client)
    const org = await den.createOrg(await den.signUp("Fixture owner"), "Formal seats fixture")
    session.metadata.org_id = org.orgId
    assert.equal(await countBillingUsers(org.orgId), 1)
    const inviteEmail = "formal-seat-invite@example.test"
    const invite = await den.request(org.owner.token, "POST", "/v1/invitations", { orgId: org.orgId, body: { email: inviteEmail, role: "member" } })
    assert.equal(invite.status, 201, summary(invite))
    assert.equal(await countBillingUsers(org.orgId), 2)
    record("SaveInvitation", undefined, { invite: "pending" })

    const now = Math.floor(Date.now() / 1000)
    const payload = JSON.stringify({ id: "evt_formal_fixture", type: "checkout.session.completed", created: now, data: { object: session } })
    const signature = `t=${now},v1=${createHmac("sha256", signingSecret).update(`${now}.${payload}`).digest("hex")}`
    const webhook = handleStripeWebhook({ payload, signature })
    // The second attempt only starts after the webhook reaches its setup-intent read.
    await Promise.race([firstCheck.promise, webhook.then(() => assert.fail("Webhook never reached the setup-intent read"))])
    const sync = syncSeatCheckoutSession({ organizationId: org.orgId, sessionId: session.id })
    async function checkRow() {
      const [rows] = await client.query("SELECT stripe_subscription_id, quantity FROM org_subscriptions WHERE organization_id = ? AND type = 'seat'", [org.orgId])
      assert.deepEqual(JSON.parse(JSON.stringify(rows)), [{ stripe_subscription_id: subscription.id, quantity: 2 }])
    }
    try {
      await webhook
      await checkRow()
      record("WriteDenQuantity", "webhook", { denSubscription: "webhook", denQuantity: 2 })
    } finally {
      releaseSecond.resolve()
    }
    assert.equal((await sync)?.stripe_subscription_id, subscription.id)
    await checkRow()
    record("WriteDenQuantity", "sync", { denSubscription: "webhook", denQuantity: 2 })
    assert.equal(keys.length, 2)
    assert.equal(created.size, 1)
    assert.deepEqual(quantities, [2, 2])

    phase = "accept"
    const person = await den.signUp("Fixture invitee", inviteEmail)
    await client.execute("UPDATE user SET email_verified = true WHERE id = ?", [person.userId])
    const accepted = await den.request(person.token, "POST", "/v1/orgs/invitations/accept", { body: { id: text(field(invite.body, "invitationId"), "fixture invitation id") } })
    assert.equal(accepted.status, 200, summary(accepted))
    assert.equal(await countBillingUsers(org.orgId), 2)
    assert.deepEqual(quantities, [2, 2], "accepting the counted placeholder must not send another quantity write")
    await checkRow()
    record("AcceptInvitation", undefined, { invite: "accepted", denQuantity: 2, stripeQuantity: 2 })
    writeFileSync(process.argv[2] ?? "seat-checkout.trace.jsonl", `${observations.map((line) => JSON.stringify(line)).join("\n")}\n`)
  } finally {
    await den.close()
  }
} finally {
  https.request = originalRequest
  await new Promise<void>((resolve) => fixture.close(() => resolve()))
}
