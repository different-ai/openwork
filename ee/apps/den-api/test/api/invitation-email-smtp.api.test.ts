import assert from "node:assert/strict"
import { createServer, type Socket } from "node:net"
import type { AddressInfo } from "node:net"
import { after, beforeEach, test } from "node:test"
import { EmailSendError, sendEmail } from "@openwork/email"
import { bootDen, field, summary, text } from "./harness.js"

const RELAY_REFUSAL = "550 5.7.1 relay smtp-internal-7.mail.example.test refused sender for upstream-account-4411"

type Relay = { mode: "accept" | "refuse" | "hang"; accepted: string[]; sockets: Set<Socket> }
const relay: Relay = { mode: "accept", accepted: [], sockets: new Set() }

const smtp = createServer((socket) => {
  relay.sockets.add(socket)
  socket.on("close", () => relay.sockets.delete(socket))
  socket.on("error", () => undefined)
  let receivingMessage = false
  let message = ""
  socket.write("220 fake.example.test ESMTP\r\n")
  socket.on("data", (chunk) => {
    const data = chunk.toString("utf8")
    if (receivingMessage) {
      message += data
      if (!message.endsWith("\r\n.\r\n")) return
      receivingMessage = false
      relay.accepted.push(message)
      message = ""
      socket.write("250 queued\r\n")
      return
    }
    const command = data.slice(0, 4).toUpperCase()
    if (command === "EHLO" || command === "HELO") socket.write("250 fake.example.test\r\n")
    else if (command === "MAIL") {
      if (relay.mode === "hang") return
      socket.write(relay.mode === "refuse" ? `${RELAY_REFUSAL}\r\n` : "250 ok\r\n")
    } else if (command === "RCPT") socket.write("250 ok\r\n")
    else if (command === "DATA") {
      receivingMessage = true
      socket.write("354 go ahead\r\n")
    } else if (command === "QUIT") socket.end("221 bye\r\n")
    else socket.write("250 ok\r\n")
  })
})
await new Promise<void>((resolve) => smtp.listen(0, "127.0.0.1", resolve))
const address: AddressInfo | string | null = smtp.address()
if (!address || typeof address === "string") throw new Error("fake SMTP relay has no port")

const den = await bootDen({ env: { OPENWORK_DEV_MODE: "0", SMTP_HOST: "127.0.0.1", SMTP_PORT: String(address.port), SMTP_SECURE: "false", SMTP_USER: "", SMTP_PASS: "", EMAIL_FROM: "OpenWork <invites@example.test>", RESEND_API_KEY: "" } })
const { client } = await import("../../src/db.js")
if (!("getConnection" in client)) throw new Error("Invitation fixtures require the disposable MySQL harness")
after(async () => {
  for (const socket of relay.sockets) socket.destroy()
  await new Promise<void>((resolve) => smtp.close(() => resolve()))
  await den.close()
})
beforeEach(() => {
  relay.mode = "accept"
  relay.accepted.length = 0
})

const org = await den.createOrg(await den.signUp("Relay Owner"), "Relay workspace")
const api = den.as(org.owner, org.orgId)

async function pendingInvitations(email: string) {
  const [rows] = await client.query("SELECT COUNT(*) AS count FROM invitation WHERE organization_id = ? AND email = ? AND status = 'pending'", [org.orgId, email])
  return Array.isArray(rows) && rows[0] && "count" in rows[0] ? Number(rows[0].count) : -1
}

test("an accepted message is the only case reported as sent", async () => {
  const email = `relay-accepted+${den.stamp}@example.test`
  const sent = await api("POST", "/v1/invitations", { email, role: "member" })
  assert.equal(sent.status, 201, summary(sent))
  assert.equal(relay.accepted.length, 1)
  assert.match(relay.accepted[0] ?? "", new RegExp(`To: ${email.replace("+", "\\+")}`))
})

test("a refused message is reported as saved and not sent, without the relay's own words", async () => {
  relay.mode = "refuse"
  const email = `relay-refused+${den.stamp}@example.test`
  const refused = await api("POST", "/v1/invitations", { email, role: "member" })
  assert.equal(refused.status, 502, summary(refused))
  assert.equal(field(refused.body, "error"), "invitation_email_failed")
  assert.equal(field(refused.body, "reason"), "nodemailer_rejected")
  assert.match(text(field(refused.body, "message"), "message"), /^The invitation is saved, but OpenWork could not confirm the email was sent\./)
  for (const leaked of ["smtp-internal-7", "upstream-account-4411", "5.7.1", "127.0.0.1", email]) {
    assert.ok(!text(field(refused.body, "message"), "message").includes(leaked), `the message must not contain ${leaked}`)
  }
  assert.ok(!refused.text.includes("smtp-internal-7") && !refused.text.includes("upstream-account-4411"))
  assert.equal(relay.accepted.length, 0)
  assert.equal(await pendingInvitations(email), 1)

  relay.mode = "accept"
  const retried = await api("POST", "/v1/invitations", { email, role: "member" })
  assert.equal(retried.status, 200, summary(retried))
  assert.equal(field(retried.body, "invitationId"), field(refused.body, "invitationId"), "sending again reuses the saved invitation")
  assert.equal(relay.accepted.length, 1)
  assert.equal(await pendingInvitations(email), 1)
})

test("a relay that never answers ends the send as an unknown outcome instead of holding the request", async () => {
  relay.mode = "hang"
  const started = Date.now()
  const outcome = await sendEmail({
    to: `relay-silent+${den.stamp}@example.test`,
    template: "organizationInvite",
    props: { inviteLink: "http://localhost:3005/join-org?invite=synthetic", invitedByName: "Relay Owner", invitedByEmail: org.owner.email, organizationName: "Relay workspace", role: "member", inviteeEmail: `relay-silent+${den.stamp}@example.test`, gettingStartedUrl: "https://example.test/start", footerLines: [] },
    config: { from: "OpenWork <invites@example.test>", smtp: { host: "127.0.0.1", port: address.port, secure: false }, sendTimeoutMs: 400 },
  }).then(() => null, (error: unknown) => error)
  assert.ok(outcome instanceof EmailSendError, String(outcome))
  assert.equal(outcome.reason, "nodemailer_rejected")
  assert.ok(Date.now() - started < 5_000, "the send is bounded")
  assert.equal(relay.accepted.length, 0)
})
