import assert from "node:assert/strict"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { after, beforeEach, test } from "node:test"
import { bootDen, field, list, summary, text } from "./harness.js"

const SES_REFUSAL = "Email address is not verified. The following identities failed the check in region US-EAST-1: internal-sender-4411@corp.example.test"
const ACCESS_KEY_ID = "AKIASYNTHETICEXAMPLE"

type SesRequest = { method: string; path: string; authorization: string; body: string }
type FakeSes = { mode: "accept" | "refuse"; requests: SesRequest[] }
const ses: FakeSes = { mode: "accept", requests: [] }

function reply(response: ServerResponse, status: number, body: unknown, errorType?: string) {
  response.writeHead(status, { "content-type": "application/json", ...(errorType ? { "x-amzn-errortype": errorType } : {}) })
  response.end(JSON.stringify(body))
}

async function readBody(request: IncomingMessage) {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks).toString("utf8")
}

const fakeSes = createServer((request, response) => {
  void readBody(request).then((body) => {
    const path = new URL(request.url ?? "/", "http://ses.local").pathname
    ses.requests.push({ method: request.method ?? "", path, authorization: request.headers.authorization ?? "", body })
    if (request.method === "POST" && path === "/v2/email/outbound-emails") {
      if (ses.mode === "refuse") return reply(response, 400, { message: SES_REFUSAL }, "MessageRejected")
      return reply(response, 200, { MessageId: `0100018f-synthetic-${ses.requests.length}` })
    }
    if (request.method === "GET" && path === "/v2/email/account") return reply(response, 200, { SendingEnabled: true, ProductionAccessEnabled: true })
    if (request.method === "GET" && path === "/v2/email/identities/example.test") return reply(response, 200, { IdentityType: "DOMAIN", VerifiedForSendingStatus: true })
    if (request.method === "GET" && path.startsWith("/v2/email/identities/")) return reply(response, 404, { message: "not found" }, "NotFoundException")
    return reply(response, 400, { message: "unexpected" }, "BadRequestException")
  })
})
await new Promise<void>((resolve) => fakeSes.listen(0, "127.0.0.1", resolve))
const address: AddressInfo | string | null = fakeSes.address()
if (!address || typeof address === "string") throw new Error("the fake SES endpoint has no port")

const den = await bootDen({
  env: {
    OPENWORK_DEV_MODE: "0",
    EMAIL_URL: "ses://us-east-1",
    EMAIL_FROM: "OpenWork <invites@example.test>",
    SMTP_HOST: "", SMTP_PORT: "", SMTP_SECURE: "", SMTP_USER: "", SMTP_PASS: "", RESEND_API_KEY: "",
    AWS_ENDPOINT_URL_SESV2: `http://127.0.0.1:${address.port}`,
    AWS_ACCESS_KEY_ID: ACCESS_KEY_ID,
    AWS_SECRET_ACCESS_KEY: "synthetic-secret-access-key-not-real",
    AWS_EC2_METADATA_DISABLED: "true",
  },
})
after(async () => {
  await new Promise<void>((resolve) => fakeSes.close(() => resolve()))
  await den.close()
})
beforeEach(() => {
  ses.mode = "accept"
  ses.requests.length = 0
})

const org = await den.createOrg(await den.signUp("SES Owner"), "SES workspace")
const api = den.as(org.owner, org.orgId)

function sends() {
  return ses.requests.filter((request) => request.method === "POST" && request.path === "/v2/email/outbound-emails")
}

test("an invitation goes out through Amazon SES, signed with the credentials of the AWS default chain", async () => {
  const email = `ses-invitee+${den.stamp}@example.test`
  const sent = await api("POST", "/v1/invitations", { email, role: "member" })
  assert.equal(sent.status, 201, summary(sent))

  const [request] = sends()
  assert.ok(request, "SES received the send")
  assert.equal(sends().length, 1)
  assert.match(request.authorization, new RegExp(`^AWS4-HMAC-SHA256 Credential=${ACCESS_KEY_ID}/\\d{8}/us-east-1/ses/aws4_request`))
  const body: unknown = JSON.parse(request.body)
  assert.equal(field(body, "FromEmailAddress"), "OpenWork <invites@example.test>")
  assert.deepEqual(field(body, "Destination", "ToAddresses"), [email])
  const raw = Buffer.from(text(field(body, "Content", "Raw", "Data"), "raw message"), "base64").toString("utf8")
  assert.match(raw, new RegExp(`^To: ${email.replace("+", "\\+")}`, "m"))
  assert.match(raw, /^Subject: .*SES workspace/m)
})

test("an SES refusal is reported as saved and not sent, without SES's own words", async () => {
  ses.mode = "refuse"
  const email = `ses-refused+${den.stamp}@example.test`
  const refused = await api("POST", "/v1/invitations", { email, role: "member" })
  assert.equal(refused.status, 502, summary(refused))
  assert.equal(field(refused.body, "error"), "invitation_email_failed")
  assert.equal(field(refused.body, "reason"), "nodemailer_rejected")
  for (const leaked of ["internal-sender-4411", "corp.example.test", "US-EAST-1", ACCESS_KEY_ID]) {
    assert.ok(!refused.text.includes(leaked), `the response must not contain ${leaked}`)
  }
  assert.equal(sends().length, 1)
})

test("the deployment check verifies the SES account and sender without sending", async () => {
  const queued = await den.asPlatformAdmin("POST", "/v1/admin/services/check")
  assert.ok(queued.status === 202 || queued.status === 429, summary(queued))
  let email: Record<string, unknown> | undefined
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const read = await den.asPlatformAdmin("GET", "/v1/admin/services")
    assert.equal(read.status, 200, summary(read))
    email = list(field(read.body, "services")).find((service) => service.id === "email")
    if (email?.state !== "unknown" || email.reason !== "not_checked") break
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  assert.equal(email?.state, "ready", JSON.stringify(email))
  assert.equal(email?.reason, "email_verified")
  assert.deepEqual(email?.notes, ["email_ses"])
  assert.deepEqual(ses.requests.map((request) => `${request.method} ${request.path}`), [
    "GET /v2/email/account",
    "GET /v2/email/identities/invites%40example.test",
    "GET /v2/email/identities/example.test",
  ])
  assert.equal(sends().length, 0)
})
