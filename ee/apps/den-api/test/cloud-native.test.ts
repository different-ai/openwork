import assert from "node:assert/strict"
import { test } from "node:test"
import type { CloudActor } from "../src/remote-sessions/cloud-actor.js"
import { createCloudNativeReads } from "../src/remote-sessions/cloud-native.js"

const actor = { organizationId: "org_test", userId: "usr_test", memberId: "mbr_test" } as CloudActor
const signal = new AbortController().signal
const args = { timeMin: "2026-12-01T00:00:00Z", timeMax: "2026-12-02T00:00:00Z" }
const calendarPath = "/v1/capabilities/google-workspace/calendar-events"
const calendarName = "native:emc_google:getCalendar"

type Dependencies = Parameters<typeof createCloudNativeReads>[0]
function setup(override: Partial<Dependencies> = {}) {
  const connection = { id: "emc_google", name: "Google Workspace", nativeProviderKey: "google-workspace", connectedForMe: true, authType: "oauth", credentialMode: "per_member" } as const
  const calls: unknown[] = []
  const adapter = createCloudNativeReads({
    resolveMember: async () => ({ userId: actor.userId, orgMembershipId: actor.memberId, teamIds: [] }),
    listConnections: async () => [connection, { ...connection, id: "emc_other", connectedForMe: false },
      { ...connection, id: "emc_microsoft", nativeProviderKey: "microsoft-365" }],
    catalog: async () => [
      { method: "GET", path: calendarPath, name: "getCalendar" },
      { method: "POST", path: calendarPath, name: "postCalendar" },
      { method: "GET", path: "/v1/capabilities/google-workspace/gmail-messages", name: "getGmail" },
      { method: "GET", path: "/v1/capabilities/google-workspace/drive-download-links", name: "getDownloadLinks" },
    ],
    featureGranted: async () => true,
    discoveryAllowed: async () => true,
    permissionRefusal: async () => null,
    read: async ({ actor: current, connection: selected, toolName }, call) => {
      calls.push({ current, connection: selected.id, toolName, call })
      return { kind: "ok", data: { events: [] } }
    },
    now: () => Date.parse("2026-12-04T00:00:00Z"),
    ...override,
  })
  return { ...adapter, calls }
}

test("discover and execute only reviewed, connected native reads with Den's canonical tool name", async () => {
  const { search, call, calls } = setup()
  const matches = await search(actor, "calendar", signal)
  assert.deepEqual(matches.map(({ name, readOnly }) => ({ name, readOnly })), [{ name: calendarName, readOnly: true }])
  const result = await call(actor, { ...matches[0], arguments: args }, signal)
  assert.equal(result.status, 200)
  assert.deepEqual(await result.json(), { text: '{"events":[]}', truncated: false })
  assert.deepEqual(calls, [{ current: actor, connection: "emc_google", toolName: "getCalendar", call: { operation: "calendar", args } }])
})

test("writes, out-of-policy GETs, other accounts, stale schemas and extra args never dispatch", async () => {
  const { search, call, calls } = setup()
  const [target] = await search(actor, "calendar", signal)
  for (const name of ["native:emc_google:postCalendar", "native:emc_google:getDownloadLinks", "native:emc_other:getCalendar", "native:emc_microsoft:getCalendar"]) {
    assert.equal((await call(actor, { ...target, name, arguments: args }, signal)).status, 403)
  }
  assert.equal((await call(actor, { ...target, schemaDigest: "stale", arguments: args }, signal)).status, 409)
  for (const invalid of [{ ...args, connectionId: "emc_other" }, { ...args, timeMax: "2027-02-10T00:00:00Z" }]) {
    assert.equal((await call(actor, { ...target, arguments: invalid }, signal)).status, 400)
  }
  assert.deepEqual(calls, [])
})

test("identity, grant and ordinary Den tool policy are checked on every operation", async () => {
  let allowed = true
  let granted = true
  let approvalRequired = false
  const adapter = setup({
    discoveryAllowed: async () => allowed,
    featureGranted: async () => granted,
    permissionRefusal: async () => approvalRequired ? { error: "needs_approval", message: "Review the request in OpenWork.", retryable: false, sameArgumentsRetryable: false } : null,
  })
  const [target] = await adapter.search(actor, "calendar", signal)
  const input = { ...target, arguments: args }
  const other = { ...actor, userId: "usr_other" as CloudActor["userId"] }
  assert.deepEqual(await adapter.search(other, "calendar", signal), [])
  assert.equal((await adapter.call(other, input, signal)).status, 403)
  approvalRequired = true
  const refused = await adapter.call(actor, input, signal)
  assert.equal(refused.status, 403)
  assert.equal((await refused.json()).error, "needs_approval")
  allowed = false
  assert.deepEqual(await adapter.search(actor, "calendar", signal), [])
  granted = false
  approvalRequired = false
  assert.deepEqual(await adapter.search(actor, "Gmail", signal), [])
  assert.equal((await adapter.call(actor, input, signal)).status, 409)
  assert.deepEqual(adapter.calls, [])
})

test("Gmail arrivals requires a bounded recent window and limit", async () => {
  const { search, call, calls } = setup()
  const [target] = await search(actor, "Gmail inbox", signal)
  assert.equal(target.name, "native:emc_google:getGmail")
  const since = "2026-12-01T00:00:00Z"
  assert.equal((await call(actor, { ...target, arguments: { since, limit: 26 } }, signal)).status, 400)
  assert.equal((await call(actor, { ...target, arguments: { since: "2026-11-01T00:00:00Z", limit: 2 } }, signal)).status, 400)
  assert.equal((await call(actor, { ...target, arguments: { since, limit: 2 } }, signal)).status, 200)
  assert.deepEqual(calls, [{ current: actor, connection: "emc_google", toolName: "getGmail", call: { operation: "mail", args: { since: Date.parse(since), limit: 2 } } }])
})
