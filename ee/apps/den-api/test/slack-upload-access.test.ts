import assert from "node:assert/strict"
import { test } from "node:test"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import type { SlackUploadAccess } from "../src/slack-uploads/contract.js"

process.env.DATABASE_URL ??= "mysql://test:test@127.0.0.1:3306/slack_upload_unit_test"
process.env.BETTER_AUTH_URL ??= "http://unit.test"
process.env.BETTER_AUTH_SECRET ??= "synthetic-slack-upload-unit-test-secret"
process.env.DEN_DB_ENCRYPTION_KEY ??= "synthetic-slack-upload-unit-test-encryption-key"
process.env.OPENWORK_DEV_MODE ??= "1"

const { createSlackUploadAccess } = await import("../src/slack-uploads/access.js")

const member = { organizationId: createDenTypeId("organization"), orgMembershipId: createDenTypeId("member") }
const first = createDenTypeId("externalMcpConnection")
const second = createDenTypeId("externalMcpConnection")
const token = "xoxp-test-not-real"
const apiBaseUrl = "https://sandbox.example/slack/teams/T01234567/api"
const account = { accessToken: token, scopes: ["chat:write", "files:write"], expiresAt: null, credentialHealth: null }
const connectMessage = "Connect your Slack account in Your Connections."
const scopeMessage = "Your Slack connection does not allow file uploads yet. Ask an admin to add the files:write permission to the Slack connection, then reconnect Slack."

type Deps = Parameters<typeof createSlackUploadAccess>[0]
type Connection = Awaited<ReturnType<Deps["listSlackConnections"]>>[number]
const slack: Connection = { id: first, toolPolicy: null, sandbox: false }
const otherSlack: Connection = { ...slack, id: second }

function access(overrides: Partial<Deps> = {}) {
  return createSlackUploadAccess({
    listSlackConnections: async (input) => {
      assert.equal(input.organizationId, member.organizationId)
      return [slack]
    },
    accessibleConnectionIds: async (input, ids) => {
      assert.deepEqual(input, member)
      return new Set(ids)
    },
    readAccount: async (input) => {
      assert.equal(input.orgMembershipId, member.orgMembershipId)
      assert.equal(input.connection.id, first)
      return { current: true, value: account }
    },
    toolPermissionRefusal: async () => null,
    fileSendsBlocked: async () => false,
    sandboxApiBase: async () => assert.fail("A real Slack connection must not use a sandbox API address"),
    ...overrides,
  })
}

function refusal(result: SlackUploadAccess, status: 403 | 409, message: string | RegExp) {
  assert.equal(result.ok, false)
  assert.equal(result.status, status)
  assert.equal(result.body.error, status === 403 ? "policy_blocked" : "needs_connection")
  assert.deepEqual(Object.keys(result.body).sort(), ["error", "message"])
  if (typeof message === "string") assert.equal(result.body.message, message)
  else assert.match(result.body.message, message)
  assert.equal(JSON.stringify(result).includes(token), false)
}

test("returns the calling member's credential on their only accessible Slack connection", async () => {
  const resolve = access({
    listSlackConnections: async () => [slack, otherSlack],
    accessibleConnectionIds: async (_, ids) => {
      assert.deepEqual(ids, [first, second])
      return new Set([first])
    },
  })
  assert.deepEqual(await resolve(member), { ok: true, token, connectionId: first })
})

test("refuses a missing Slack connection", async () => {
  const resolve = access({ listSlackConnections: async () => [] })
  refusal(await resolve(member), 409, connectMessage)
})

test("requires connectionId when more than one accessible Slack connection exists", async () => {
  const resolve = access({
    listSlackConnections: async () => [slack, otherSlack],
    readAccount: async () => assert.fail("Must not read either account when the connection is ambiguous"),
  })
  refusal(await resolve(member), 409, /[Pp]ass connectionId/)
})

test("an unknown or invalid explicit connection never falls back", async () => {
  const resolve = access({
    listSlackConnections: async (input) => {
      assert.equal(input.connectionId, second)
      return [slack]
    },
    readAccount: async () => assert.fail("Must not read a different account"),
  })
  refusal(await resolve({ ...member, connectionId: second }), 409, connectMessage)
  refusal(await resolve({ ...member, connectionId: "emc_invalid" }), 409, connectMessage)
})

test("uses only the explicitly selected accessible connection", async () => {
  const resolve = access({ listSlackConnections: async () => [slack, otherSlack] })
  assert.deepEqual(await resolve({ ...member, connectionId: first }), { ok: true, token, connectionId: first })
})

test("refuses access to an ungranted connection without reading the account", async () => {
  const resolve = access({
    accessibleConnectionIds: async () => new Set(),
    readAccount: async () => assert.fail("Must not read the credential without a grant"),
  })
  refusal(await resolve(member), 409, /not been granted access/)
})

for (const [name, allDisabled, disabledTools] of [
  ["all connector tools", true, []],
  ["slack_send_message", false, ["slack_send_message"]],
  ["slack_upload_files", false, ["slack_upload_files"]],
] as const) {
  test(`refuses when the admin disabled ${name}`, async () => {
    const resolve = access({
      listSlackConnections: async () => [{ ...slack, toolPolicy: { version: 1, allDisabled, disabledTools: [...disabledTools] } }],
      readAccount: async () => assert.fail("Must not read the credential for a disabled tool"),
    })
    refusal(await resolve(member), 403, /disabled for your organization/)
  })
}

test("refuses when the organization blocks sending files to connected accounts", async () => {
  const resolve = access({
    fileSendsBlocked: async (input) => {
      assert.deepEqual(input, member)
      return true
    },
    readAccount: async () => assert.fail("Must not read the credential when file sends are blocked"),
  })
  refusal(await resolve(member), 403, /blocks sending files to connected accounts, so nothing was uploaded to Slack/)
})

test("refuses when ordinary organization, team or member tool rules do not allow the upload", async () => {
  const message = "Uploading files to Slack is blocked by your organization's tool permissions."
  const resolve = access({
    toolPermissionRefusal: async () => message,
    readAccount: async () => assert.fail("Must not read the credential after a tool permission refusal"),
  })
  refusal(await resolve(member), 403, message)
})

for (const [name, stored] of [
  ["not current", { current: false }],
  ["not connected", { current: true, value: null }],
  ["without an access token", { current: true, value: { ...account, accessToken: null } }],
  ["expired", { current: true, value: { ...account, expiresAt: new Date(0) } }],
  ["marked for reconnect", { current: true, value: { ...account, credentialHealth: { version: 1, status: "reconnect_required", reason: "authorization_rejected", checkedAt: new Date(0).toISOString() } } }],
] satisfies [string, Awaited<ReturnType<Deps["readAccount"]>>][]) {
  test(`asks to connect when the credential is ${name}`, async () => {
    const resolve = access({ readAccount: async () => stored })
    refusal(await resolve(member), 409, connectMessage)
  })
}

test("requires a known files:write grant", async () => {
  for (const scopes of [["files:read", "files:write-extra"], [], null]) {
    const resolve = access({ readAccount: async () => ({ current: true, value: { ...account, scopes } }) })
    refusal(await resolve(member), 409, scopeMessage)
  }
})

test("accepts Slack's comma-separated grant names", async () => {
  const resolve = access({ readAccount: async () => ({ current: true, value: { ...account, scopes: ["chat:write,files:write"] } }) })
  assert.deepEqual(await resolve(member), { ok: true, token, connectionId: first })
})

test("passes through the sandbox Slack API base only for sandbox Slack", async () => {
  const resolve = access({
    listSlackConnections: async () => [{ ...slack, sandbox: true }],
    sandboxApiBase: async (id) => {
      assert.equal(id, first)
      return apiBaseUrl
    },
  })
  assert.deepEqual(await resolve(member), { ok: true, token, connectionId: first, apiBaseUrl })
})

test("never sends a sandbox Slack credential to real Slack when its API base is unavailable", async () => {
  const resolve = access({
    listSlackConnections: async () => [{ ...slack, sandbox: true }],
    sandboxApiBase: async () => null,
  })
  refusal(await resolve(member), 409, /sandbox Slack connection is no longer available/)
})
