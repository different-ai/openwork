import assert from "node:assert/strict"
import { after, test } from "node:test"
import { bootDen, field, list, summary, text } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud" } })
after(() => den.close())

function ask(email: string, extra: Record<string, unknown> = {}, address = "198.51.100.20") {
  return den.request(null, "POST", "/v1/download-link", { headers: { "x-real-ip": address }, body: { email, ...extra } })
}

async function lastEmail() {
  const listed = await den.request(null, "GET", "/v1/dev/emails?template=downloadLink")
  const preview = await den.request(null, "GET", "/v1/dev/emails/last?template=downloadLink")
  return { to: list(field(listed.body, "emails")).map((email) => email.to), html: preview.text.replaceAll("&amp;", "&") }
}

test("nothing is emailed until the feature is turned on", async () => {
  const refused = await ask(`early+${den.stamp}@example.test`)
  assert.equal(refused.status, 404, summary(refused))
  assert.deepEqual((await lastEmail()).to, [])
})

test("a phone visitor from an ad gets the download link with that ad's campaign on it", async () => {
  assert.equal((await den.asPlatformAdmin("PUT", "/v1/admin/features/landingDownloadLinkEmail", { enabled: true })).status, 200)
  const email = `Reader+${den.stamp}@Example.test`
  const sent = await ask(email, { campaign: { utm_source: "reddit", utm_medium: "paid-social", utm_campaign: "reddit-cowork-alt", utm_content: "a3" } })
  assert.equal(sent.status, 200, summary(sent))

  const delivered = await lastEmail()
  assert.equal(delivered.to[0], email.toLowerCase())
  assert.ok(
    delivered.html.includes("https://openworklabs.com/download?utm_source=reddit&utm_medium=paid-social&utm_campaign=reddit-cowork-alt&utm_content=a3&ref=emailed-link"),
    "the link carries the campaign across devices",
  )
})

test("a visitor with no campaign gets a link counted as the email itself", async () => {
  const sent = await ask(`organic+${den.stamp}@example.test`)
  assert.equal(sent.status, 200, summary(sent))
  assert.ok((await lastEmail()).html.includes("https://openworklabs.com/download?utm_source=openwork&utm_medium=email&utm_campaign=download-link&ref=emailed-link"))
})

test("the link can only ever point at the download page", async () => {
  for (const body of [
    { email: "not-an-email" },
    { email: `a+${den.stamp}@example.test`, campaign: { utm_source: "https://evil.example/?x=<script>" } },
    { email: `a+${den.stamp}@example.test`, downloadUrl: "https://evil.example" },
    { email: `a+${den.stamp}@example.test`, campaign: { next: "https://evil.example" } },
  ]) {
    const refused = await den.request(null, "POST", "/v1/download-link", { headers: { "x-real-ip": "198.51.100.21" }, body })
    assert.equal(refused.status, 400, summary(refused))
  }
})

test("one mailbox cannot be flooded, whoever asks", async () => {
  const email = `flooded+${den.stamp}@example.test`
  const statuses: number[] = []
  for (let attempt = 0; attempt < 4; attempt += 1) {
    statuses.push((await ask(email, {}, `192.0.2.${attempt + 1}`)).status)
  }
  assert.deepEqual(statuses, [200, 200, 200, 429])
})

test("turning the feature off stops the emails", async () => {
  assert.equal((await den.asPlatformAdmin("PUT", "/v1/admin/features/landingDownloadLinkEmail", { killed: true })).status, 200)
  const refused = await ask(`late+${den.stamp}@example.test`)
  assert.equal(refused.status, 404, summary(refused))
})

test("a member's email links to Den, where a new session downloads the approved release", async () => {
  const { owner, orgId } = await den.createOrg(await den.signUp("Download owner"), "Download workspace")
  const versions = await den.as(owner, orgId)("PATCH", "/v1/org", { allowedDesktopVersions: ["1.2.10", "1.2.9"] })
  assert.equal(versions.status, 200, summary(versions))
  const member = await den.newMember(owner, orgId, "Download member")

  const sent = await den.request(member.token, "POST", "/v1/me/send-download-link")
  assert.equal(sent.status, 200, summary(sent))
  const delivered = await lastEmail()
  assert.equal(delivered.to[0], member.email)
  assert.ok(delivered.html.includes('href="http://localhost:3005/install"'))
  assert.ok(!delivered.html.includes('href="https://openworklabs.com/download'))

  assert.equal((await den.request(null, "GET", "/v1/me/install/win-x64")).status, 401)
  const signIn = await den.signIn(member.email)
  assert.equal(signIn.status, 200, summary(signIn))
  const download = await den.request(text(field(signIn.body, "token"), "session token"), "GET", "/v1/me/install/win-x64")
  assert.equal(download.status, 302, summary(download))
  assert.match(download.headers.get("location") ?? "", /\/v1\.2\.10\/openwork-cloud-win-x64-1\.2\.10\.exe$/)
})

test("an account without a workspace can still download from the public page", async () => {
  const user = await den.signUp("Download user without workspace")
  const sent = await den.request(user.token, "POST", "/v1/me/send-download-link")
  assert.equal(sent.status, 200, summary(sent))
  const delivered = await lastEmail()
  assert.equal(delivered.to[0], user.email)
  assert.ok(delivered.html.includes('href="https://openworklabs.com/download"'))
})
