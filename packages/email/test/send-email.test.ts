import assert from "node:assert/strict"
import { createServer, type AddressInfo, type Socket } from "node:net"
import { after, beforeEach, test } from "node:test"
import { GetAccountCommand, GetEmailIdentityCommand, SendEmailCommand } from "@aws-sdk/client-sesv2"
import { EmailSendError, sendEmail, verifyEmailTransport, type EmailSendConfig, type SesClient } from "../src/index.js"

const FROM = "OpenWork <invites@example.test>"
const inviteProps = {
  inviteLink: "https://openwork.example.test/join-org?invite=synthetic",
  invitedByName: "Relay Owner",
  invitedByEmail: "owner@example.test",
  organizationName: "Relay workspace",
  role: "member",
  inviteeEmail: "invitee@example.test",
  gettingStartedUrl: "https://example.test/start",
  footerLines: [],
}

type Relay = { commands: string[]; accepted: string[]; sockets: Set<Socket> }
const relay: Relay = { commands: [], accepted: [], sockets: new Set() }
const plaintextRelay = createServer((socket) => {
  relay.sockets.add(socket)
  socket.on("close", () => relay.sockets.delete(socket))
  socket.on("error", () => undefined)
  let receivingMessage = false
  let message = ""
  socket.write("220 relay.example.test ESMTP\r\n")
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
    relay.commands.push(command)
    if (command === "EHLO" || command === "HELO") socket.write("250-relay.example.test\r\n250 AUTH PLAIN LOGIN\r\n")
    else if (command === "DATA") {
      receivingMessage = true
      socket.write("354 go ahead\r\n")
    } else if (command === "QUIT") socket.end("221 bye\r\n")
    else if (command === "AUTH") socket.write("235 accepted\r\n")
    else socket.write("250 ok\r\n")
  })
})
await new Promise<void>((resolve) => plaintextRelay.listen(0, "127.0.0.1", resolve))
const relayAddress: AddressInfo | string | null = plaintextRelay.address()
if (!relayAddress || typeof relayAddress === "string") throw new Error("the fake relay has no port")
const relayPort = relayAddress.port

after(async () => {
  for (const socket of relay.sockets) socket.destroy()
  await new Promise<void>((resolve) => plaintextRelay.close(() => resolve()))
})
beforeEach(() => {
  relay.commands.length = 0
  relay.accepted.length = 0
})

function invite(config: EmailSendConfig, headers?: Record<string, string>) {
  return sendEmail({ to: "invitee@example.test", template: "organizationInvite", props: inviteProps, config: { from: FROM, sendTimeoutMs: 2_000, ...config }, headers })
}

async function rejection(promise: Promise<unknown>): Promise<EmailSendError> {
  const outcome = await promise.then(() => null, (error: unknown) => error)
  assert.ok(outcome instanceof EmailSendError, String(outcome))
  return outcome
}

test("smtp:// refuses a server that does not offer STARTTLS before any credential or message is sent", async () => {
  const refused = await rejection(invite({ url: `smtp://mailer:never-sent@127.0.0.1:${relayPort}` }))
  assert.equal(refused.reason, "nodemailer_rejected")
  assert.ok(!relay.commands.includes("AUTH"), relay.commands.join(","))
  assert.ok(!relay.commands.includes("MAIL"), relay.commands.join(","))
  assert.equal(relay.accepted.length, 0)
})

test("smtp://...?tls=none delivers to a relay on a trusted network", async () => {
  await invite({ url: `smtp://127.0.0.1:${relayPort}?tls=none` })
  assert.equal(relay.accepted.length, 1)
  assert.match(relay.accepted[0] ?? "", /^From: OpenWork <invites@example\.test>/m)
  assert.ok(!relay.commands.includes("AUTH"))
})

test("the legacy SMTP settings still upgrade only when offered, as they always did", async () => {
  await invite({ smtp: { host: "127.0.0.1", port: relayPort, secure: false } })
  assert.equal(relay.accepted.length, 1)
})

test("an invalid EMAIL_URL stops the send without falling back to the legacy settings", async () => {
  const refused = await rejection(invite({ url: "smtp://user@relay.example.test", smtp: { host: "127.0.0.1", port: relayPort } }))
  assert.equal(refused.reason, "email_not_configured")
  assert.match(refused.detail ?? "", /^EMAIL_URL is not valid: /)
  assert.ok(!(refused.detail ?? "").includes("relay.example.test"))
  assert.equal(relay.commands.length, 0)
})

type FakeSes = { commands: unknown[]; client: SesClient }
function fakeSes(answer: (command: unknown) => unknown): FakeSes {
  const commands: unknown[] = []
  return {
    commands,
    client: {
      async send(command: unknown) {
        commands.push(command)
        const result = answer(command)
        if (result instanceof Error) throw result
        return result
      },
    },
  }
}

function awsError(name: string, httpStatusCode = 400) {
  return Object.assign(new Error(`synthetic ${name}`), { name, $metadata: { httpStatusCode } })
}

test("ses:// sends one raw message through SES with the configured sender, headers and configuration set", async () => {
  const ses = fakeSes(() => ({ MessageId: "0100018f-synthetic" }))
  const regions: string[] = []
  await invite({
    url: "ses://eu-west-1?configurationSet=openwork-transactional",
    sesClient: (region) => { regions.push(region); return ses.client },
  }, { "List-Unsubscribe": "<https://openwork.example.test/u>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" })
  assert.deepEqual(regions, ["eu-west-1"])
  assert.equal(ses.commands.length, 1)
  const command = ses.commands[0]
  assert.ok(command instanceof SendEmailCommand)
  assert.equal(command.input.FromEmailAddress, FROM)
  assert.deepEqual(command.input.Destination?.ToAddresses, ["invitee@example.test"])
  assert.equal(command.input.ConfigurationSetName, "openwork-transactional")
  const raw = Buffer.from(command.input.Content?.Raw?.Data ?? new Uint8Array()).toString("utf8")
  assert.match(raw, /^Subject: .*Relay workspace/m)
  assert.match(raw, /^List-Unsubscribe: <https:\/\/openwork\.example\.test\/u>/m)
  assert.match(raw, /^List-Unsubscribe-Post: List-Unsubscribe=One-Click/m)
  assert.match(raw, /join-org\?invite=3Dsynthetic|join-org\?invite=synthetic/)
})

test("an SES refusal is a failed send, and a missing sender never calls SES", async () => {
  const refusing = fakeSes(() => awsError("MessageRejected"))
  const refused = await rejection(invite({ url: "ses://us-east-1", sesClient: () => refusing.client }))
  assert.equal(refused.reason, "nodemailer_rejected")

  const unused = fakeSes(() => ({ MessageId: "never" }))
  const noSender = await rejection(invite({ url: "ses://us-east-1", from: undefined, sesClient: () => unused.client }))
  assert.equal(noSender.reason, "email_not_configured")
  assert.equal(unused.commands.length, 0)
})

type SesAccount = { SendingEnabled?: boolean; ProductionAccessEnabled?: boolean }
function sesAccount(account: SesAccount, identities: Record<string, boolean>, failure?: Error) {
  return fakeSes((command) => {
    if (failure) return failure
    if (command instanceof GetAccountCommand) return account
    if (command instanceof GetEmailIdentityCommand) {
      const identity = command.input.EmailIdentity ?? ""
      return identity in identities ? { VerifiedForSendingStatus: identities[identity] } : awsError("NotFoundException", 404)
    }
    if (command instanceof SendEmailCommand) throw new Error("the readiness check must never send")
    return awsError("UnexpectedCommand")
  })
}

async function checkSes(ses: FakeSes, from = FROM) {
  const check = await verifyEmailTransport({ url: "ses://us-east-1", from }, { timeoutMs: 500, sesClient: () => ses.client })
  assert.equal(check.provider, "ses")
  return "outcome" in check ? check.outcome : null
}

test("the SES readiness check reads the account and the sender's identity and never sends", async () => {
  const live = { SendingEnabled: true, ProductionAccessEnabled: true }
  assert.equal(await checkSes(sesAccount(live, { "invites@example.test": true })), "verified")
  assert.equal(await checkSes(sesAccount(live, { "example.test": true })), "verified")
  assert.equal(await checkSes(sesAccount(live, { "invites@example.test": false, "example.test": true })), "verified")
  assert.equal(await checkSes(sesAccount(live, { "example.test": false })), "sender_unverified")
  assert.equal(await checkSes(sesAccount(live, { "example.test": true }), "Invites <invites@mail.eu.example.test>"), "verified")
  assert.equal(await checkSes(sesAccount(live, { "eu.example.test": true }), "invites@mail.eu.example.test"), "verified")
  assert.equal(await checkSes(sesAccount(live, { "mail.example.test": true }), "invites@example.test"), "sender_unverified")
  assert.equal(await checkSes(sesAccount(live, { "test": true }), "invites@mail.example.test"), "sender_unverified")
  assert.equal(await checkSes(sesAccount(live, {}), "not an address"), "sender_unverified")
  assert.equal(await checkSes(sesAccount({ SendingEnabled: true, ProductionAccessEnabled: false }, { "example.test": true })), "sending_restricted")
  assert.equal(await checkSes(sesAccount({ SendingEnabled: false, ProductionAccessEnabled: true }, { "example.test": true })), "sending_restricted")
  assert.equal(await checkSes(sesAccount(live, {}, awsError("CredentialsProviderError"))), "auth_failed")
  assert.equal(await checkSes(sesAccount(live, {}, awsError("AccessDeniedException", 403))), "auth_failed")
  assert.equal(await checkSes(sesAccount(live, {}, Object.assign(new Error("refused"), { code: "ECONNREFUSED" }))), "unreachable")
  assert.equal(await checkSes(sesAccount(live, {}, awsError("InternalFailure", 500))), "unreachable")
  assert.equal(await checkSes(sesAccount(live, {}, awsError("Mystery", 418))), "unexpected_response")
})

test("the SES readiness check ends at its deadline", async () => {
  const hanging: SesClient = { send: () => new Promise<never>(() => undefined) }
  const started = Date.now()
  const check = await verifyEmailTransport({ url: "ses://us-east-1", from: FROM }, { timeoutMs: 100, sesClient: () => hanging })
  assert.deepEqual(check, { provider: "ses", outcome: "timeout" })
  assert.ok(Date.now() - started < 2_000)
})

test("the readiness check reports an invalid EMAIL_URL without contacting anything", async () => {
  const unused = fakeSes(() => ({}))
  const check = await verifyEmailTransport({ url: "ses://AKIA:secret@us-east-1", from: FROM }, { timeoutMs: 100, sesClient: () => unused.client })
  assert.deepEqual(check, { provider: "invalid" })
  assert.equal(unused.commands.length, 0)
})
