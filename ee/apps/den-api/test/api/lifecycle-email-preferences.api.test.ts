import assert from "node:assert/strict"
import { after, test } from "node:test"
import { bootDen, field } from "./harness.js"
import { LIFECYCLE_EMAIL_TOPICS, type LifecycleEmailTopic } from "../../src/lifecycle-emails/policy.js"

const den = await bootDen()
after(() => den.close())
const { isLifecycleUnsubscribed, lifecycleUnsubscribeUrl, recordLifecycleUnsubscribe } = await import("../../src/lifecycle-emails/ledger.js")
const PREFERENCES = "/v1/email/preferences"
const FORM_HEADERS = { "content-type": "application/x-www-form-urlencoded" }

function createLinks(email: string, topic?: LifecycleEmailTopic) {
  const link = new URL(lifecycleUnsubscribeUrl(email, topic))
  const token = link.searchParams.get("token")!
  return {
    unsubscribe: `${link.pathname}${link.search}`,
    preferences: `${PREFERENCES}?${new URLSearchParams({ email, token })}`,
    token,
  }
}

function setPreference(email: string, token: string, topic: string, state: string) {
  return den.request(null, "POST", PREFERENCES, {
    headers: FORM_HEADERS,
    rawBody: new URLSearchParams({ email, token, topic, state }).toString(),
  })
}

function assertHtml(response: Awaited<ReturnType<typeof den.request>>, status = 200) {
  assert.equal(response.status, status, response.text)
  assert.match(response.headers.get("content-type") ?? "", /^text\/html/)
  assert.equal(response.headers.get("cache-control"), "no-store")
}

function assertTopic(html: string, topic: string, state: "On" | "Off") {
  const section = html.split(`<h2>${topic}</h2>`)[1]?.split("</section>")[0] ?? ""
  assert.match(section, new RegExp(`<p>Status: <strong>${state}</strong></p>`))
}

async function assertStillSubscribed(email: string) {
  assert.equal(await isLifecycleUnsubscribed(email), false)
  for (const topic of LIFECYCLE_EMAIL_TOPICS) assert.equal(await isLifecycleUnsubscribed(email, topic), false)
}

test("a topic link only opts out of that topic and links to read-only preferences", async () => {
  const email = "topic-link@example.test"
  const { unsubscribe, preferences } = createLinks(email, "onboarding")
  const response = await den.request(null, "GET", unsubscribe)
  assertHtml(response)
  assert.match(response.text, /Getting-started tips/)
  assert.match(response.text, /How to set up OpenWork/)
  assert.match(response.text, /Invitations and sign-in emails still arrive/)
  assert.ok(response.text.includes(`href="${preferences.replaceAll("&", "&amp;")}">Manage email preferences</a>`))
  assert.doesNotMatch(response.text, /href="\/v1\/email\/unsubscribe/)
  assertHtml(await den.request(null, "GET", `${preferences}&topic=all&state=on`))
  assert.equal(await isLifecycleUnsubscribed(email, "onboarding"), true)
  assert.equal(await isLifecycleUnsubscribed(email, "usage_alerts"), false)
  assert.equal(await isLifecycleUnsubscribed(email), false)
})

test("a link without a topic still opts out of all lifecycle emails", async () => {
  const email = "global-link@example.test"
  const { unsubscribe } = createLinks(email)
  const response = await den.request(null, "GET", unsubscribe)
  assertHtml(response)
  assert.match(response.text, /Manage email preferences/)
  assert.match(response.text, /Invitations and sign-in emails still arrive/)
  assert.equal(await isLifecycleUnsubscribed(email), true)
  for (const topic of LIFECYCLE_EMAIL_TOPICS) assert.equal(await isLifecycleUnsubscribed(email, topic), true)
})

test("one-click POST with a topic returns JSON and opts out of only that topic", async () => {
  const email = "one-click@example.test"
  const { unsubscribe } = createLinks(email, "usage_alerts")
  const response = await den.request(null, "POST", unsubscribe, { headers: FORM_HEADERS, rawBody: "List-Unsubscribe=One-Click" })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get("cache-control"), "no-store")
  assert.deepEqual(response.body, { ok: true })
  assert.equal(await isLifecycleUnsubscribed(email, "usage_alerts"), true)
  assert.equal(await isLifecycleUnsubscribed(email, "product_updates"), false)
  assert.equal(await isLifecycleUnsubscribed(email), false)
})

test("HEAD probes and non-one-click POST bodies do not unsubscribe; multipart one-click works", async () => {
  const email = "scanner@example.test"
  const { unsubscribe } = createLinks(email, "onboarding")
  const probe = await den.request(null, "HEAD", unsubscribe)
  assert.equal(probe.status, 200, probe.text)
  assert.equal(probe.text, "")
  const invalid = await den.request(null, "POST", unsubscribe, { headers: FORM_HEADERS, rawBody: "List-Unsubscribe=Not-One-Click" })
  assert.equal(invalid.status, 400, invalid.text)
  await assertStillSubscribed(email)

  const response = await den.request(null, "POST", unsubscribe, {
    headers: { "content-type": "multipart/form-data; boundary=lifecycle-test" },
    rawBody: '--lifecycle-test\r\nContent-Disposition: form-data; name="List-Unsubscribe"\r\n\r\nOne-Click\r\n--lifecycle-test--\r\n',
  })
  assert.equal(response.status, 200, response.text)
  assert.equal(await isLifecycleUnsubscribed(email, "onboarding"), true)
  assert.equal(await isLifecycleUnsubscribed(email), false)
})

test("the preference token authenticates only its normalized address", async () => {
  const email = "cafe+tag@example.test"
  const { token, unsubscribe } = createLinks(email)
  assertHtml(await setPreference("  CAFE+TAG@EXAMPLE.TEST  ", token, "all", "off"))
  assert.equal(await isLifecycleUnsubscribed(email), true)

  for (const other of ["cafe@example.test", "cafe+other@example.test", "café+tag@example.test", "cafe\u0301+tag@example.test"]) {
    assertHtml(await setPreference(other, token, "all", "on"), 400)
    const path = unsubscribe.replace(encodeURIComponent(email), encodeURIComponent(other))
    assertHtml(await den.request(null, "GET", path), 400)
  }
  const unsigned = await den.request(null, "POST", PREFERENCES, {
    headers: { ...FORM_HEADERS, origin: "https://outside.example.test" },
    rawBody: new URLSearchParams({ email, topic: "all", state: "on" }).toString(),
  })
  assert.equal(unsigned.status, 400, unsigned.text)
  assert.equal(await isLifecycleUnsubscribed(email), true)
})

test("an ASCII preference token cannot clear a legacy opt-out that collates to the same key", async () => {
  const ascii = "legacy-cafe@example.test"
  const accented = "legacy-café@example.test"
  await recordLifecycleUnsubscribe(accented)
  assert.equal(await isLifecycleUnsubscribed(ascii), false)
  assertHtml(await setPreference(ascii, createLinks(ascii).token, "all", "on"))
  assert.equal(await isLifecycleUnsubscribed(accented), true)
})

test("preferences show topic states, support topic changes, and restore prior choices after a global opt-out", async () => {
  const email = "preferences@example.test"
  const { token, preferences } = createLinks(email)
  const off = await setPreference(email, token, "onboarding", "off")
  assertHtml(off)
  assert.match(off.text, /role="status"><strong>Your email preferences were saved\./)
  assert.equal(await isLifecycleUnsubscribed(email, "onboarding"), true)

  const current = await den.request(null, "GET", preferences)
  assertHtml(current)
  assertTopic(current.text, "Getting-started tips", "Off")
  assertTopic(current.text, "Usage and limit alerts", "On")
  assertTopic(current.text, "Product updates", "On")
  assert.match(current.text, /<form method="post" action="\/v1\/email\/preferences">/)
  assert.match(current.text, /name="topic" value="onboarding">\s*<input type="hidden" name="state" value="on">/)

  const restoredTopic = await setPreference(email, token, "onboarding", "on")
  assertHtml(restoredTopic)
  assertTopic(restoredTopic.text, "Getting-started tips", "On")
  assert.equal(await isLifecycleUnsubscribed(email, "onboarding"), false)

  assertHtml(await setPreference(email, token, "product_updates", "off"))
  const allOff = await setPreference(email, token, "all", "off")
  assertHtml(allOff)
  assert.match(allOff.text, /Resubscribe/)
  assertTopic(allOff.text, "Getting-started tips", "Off")
  assertTopic(allOff.text, "Usage and limit alerts", "Off")
  assertTopic(allOff.text, "Product updates", "Off")
  assert.equal(await isLifecycleUnsubscribed(email), true)

  const resubscribed = await setPreference(email, token, "all", "on")
  assertHtml(resubscribed)
  assert.match(resubscribed.text, /Unsubscribe from everything/)
  assertTopic(resubscribed.text, "Getting-started tips", "On")
  assertTopic(resubscribed.text, "Usage and limit alerts", "On")
  assertTopic(resubscribed.text, "Product updates", "Off")
  assert.equal(await isLifecycleUnsubscribed(email), false)
  assert.equal(await isLifecycleUnsubscribed(email, "onboarding"), false)
  assert.equal(await isLifecycleUnsubscribed(email, "product_updates"), true)
})

test("tampered tokens and unknown topics are rejected without recording any opt-out", async () => {
  const email = "invalid-link@example.test"
  const { unsubscribe, preferences, token } = createLinks(email)
  const tampered = `${token[0] === "a" ? "b" : "a"}${token.slice(1)}`
  for (const path of [
    unsubscribe.replace(token, tampered),
    `${unsubscribe}&topic=unknown`,
    `${unsubscribe}&topic=onboarding&topic=product_updates`,
    preferences.replace(token, tampered),
  ]) {
    const response = await den.request(null, "GET", path)
    assertHtml(response, 400)
    assert.match(response.text, /This link doesn&#39;t work/)
  }
  for (const path of [unsubscribe.replace(token, tampered), `${unsubscribe}&topic=unknown`]) {
    const response = await den.request(null, "POST", path, { headers: FORM_HEADERS, rawBody: "List-Unsubscribe=One-Click" })
    assert.equal(response.status, 400)
    assert.match(response.headers.get("content-type") ?? "", /^application\/json/)
    assert.equal(response.headers.get("cache-control"), "no-store")
  }
  assertHtml(await setPreference(email, tampered, "all", "off"), 400)
  assertHtml(await setPreference(email, token, "unknown", "off"), 400)
  assertHtml(await setPreference(email, token, "all", "unknown"), 400)
  await assertStillSubscribed(email)
})

test("the preferences page HTML-escapes the signed address in the page and form fields", async () => {
  const email = "o'learner+test@example.test"
  const { preferences } = createLinks(email)
  const response = await den.request(null, "GET", preferences)
  assertHtml(response)
  assert.equal(response.headers.get("referrer-policy"), "no-referrer")
  assert.match(response.text, /<strong>o&#39;learner\+test@example\.test<\/strong>/)
  assert.match(response.text, /name="email" value="o&#39;learner\+test@example\.test"/)
  assert.ok(!response.text.includes(email))
})

test("the signed email routes are not exposed in OpenAPI", async () => {
  const response = await den.request(null, "GET", "/openapi.json")
  assert.equal(response.status, 200)
  assert.equal(field(response.body, "paths", "/v1/email/unsubscribe"), undefined)
  assert.equal(field(response.body, "paths", PREFERENCES), undefined)
})
