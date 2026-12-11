import assert from "node:assert/strict"
import { after, test } from "node:test"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { formatRecordReference, formatWhoReference, grantRecordPermissionSchema, parseRecordReference, parseWhoReference, recordPermissionSchema } from "@openwork/types/den/record-permissions"
import { filterPersonalAgents } from "../src/mcp/catalog-availability.js"

process.env.DATABASE_URL ??= "mysql://test:test@127.0.0.1:3306/record_permissions_unit_test"
process.env.BETTER_AUTH_URL ??= "http://unit.test"
process.env.BETTER_AUTH_SECRET ??= "synthetic-record-permissions-unit-test-secret"
process.env.DEN_DB_ENCRYPTION_KEY ??= "synthetic-record-permissions-unit-test-encryption-key"
process.env.OPENWORK_DEV_MODE ??= "1"

const { client, readClient } = await import("../src/db.js")
const { recordKindEntry, recordKindEntryForStorage, storageRecordKind, wirePart } = await import("../src/record-permissions/registry.js")

after(async () => {
  if ("end" in client) await client.end()
  if (readClient && readClient !== client && "end" in readClient) await readClient.end()
})

test("record references round-trip for a whole agent and its routines", () => {
  for (const [text, record] of [
    ["agent:pga_abc", { kind: "agent", id: "pga_abc" }],
    ["agent:pga_abc/routines", { kind: "agent", id: "pga_abc", part: "routines" }],
  ] as const) {
    assert.deepEqual(parseRecordReference(text), record)
    assert.equal(formatRecordReference(record), text)
  }
})

test("record references reject malformed text", () => {
  for (const text of [
    ":pga_abc",
    "agent:",
    "Agent:pga_abc",
    "agent:pga_abc/routines/history",
    "agent:pga_abc/",
    "agent:pga abc",
    "agent:pga_abc\n",
  ]) {
    assert.equal(parseRecordReference(text), null, JSON.stringify(text))
  }
})

test("formatRecordReference omits a null or undefined part", () => {
  for (const part of [null, undefined]) {
    assert.equal(formatRecordReference({ kind: "agent", id: "pga_abc", part }), "agent:pga_abc")
  }
})

test("who references round-trip without a part and reject parts and unknown kinds", () => {
  for (const [text, who] of [
    ["agent:pga_abc", { kind: "agent", id: "pga_abc" }],
    ["member:om_abc", { kind: "member", id: "om_abc" }],
    ["team:tem_abc", { kind: "team", id: "tem_abc" }],
  ] as const) {
    assert.deepEqual(parseWhoReference(text), who)
    assert.equal(formatWhoReference(who), text)
  }
  assert.equal(parseWhoReference("agent:pga_abc/routines"), null)
  assert.equal(parseWhoReference("computer:cmp_abc"), null)
})

test("grant requests and permission responses accept only write access", () => {
  const agent = { kind: "agent", id: "pga_abc" }
  const grant = { record: agent, who: agent }
  assert.ok(grantRecordPermissionSchema.safeParse({ ...grant, access: "write" }).success)
  assert.equal(grantRecordPermissionSchema.safeParse({ ...grant, access: "read" }).success, false)
  assert.deepEqual(recordPermissionSchema.shape.access.options, ["write"])
})

test("the registry recognizes only the exact agent kind", () => {
  assert.equal(recordKindEntry("agent")?.kind, "agent")
  for (const kind of ["computer", "", "Agent"]) {
    assert.equal(recordKindEntry(kind), undefined, JSON.stringify(kind))
  }
})

test("the registry maps the whole agent and four parts to storage kinds and back", () => {
  const entry = recordKindEntry("agent")
  assert.ok(entry)
  for (const [part, storedKind] of [
    [undefined, "agent"],
    ["brief", "agent_brief"],
    ["routines", "agent_routines"],
    ["memory", "agent_memory"],
    ["history", "agent_history"],
  ] as const) {
    assert.equal(storageRecordKind(entry, part), storedKind)
    assert.equal(wirePart(entry, storedKind), part ?? null)
    assert.equal(recordKindEntryForStorage(storedKind), entry)
  }
  for (const part of ["tools", "budget", "sharing", "permissions", "execution_target"]) {
    assert.equal(storageRecordKind(entry, part), undefined, part)
  }
})

test("the agent entry enforces permissions only for the agent on its own record", () => {
  const entry = recordKindEntry("agent")
  assert.ok(entry)
  const recordId = createDenTypeId("personalAgent")
  assert.equal(entry.enforces({ recordId, who: { kind: "agent", id: recordId } }), true)
  for (const who of [
    { kind: "agent", id: createDenTypeId("personalAgent") },
    { kind: "member", id: createDenTypeId("orgMembership") },
    { kind: "team", id: createDenTypeId("team") },
    { kind: "agent", id: "pga_invalid" },
  ] as const) {
    assert.equal(entry.enforces({ recordId, who }), false, JSON.stringify(who))
  }
})

test("the agent entry exposes the ordered four-write starter template", () => {
  const entry = recordKindEntry("agent")
  assert.ok(entry)
  assert.ok(entry.starter)
  const recordId = createDenTypeId("personalAgent")
  assert.deepEqual(entry.starter.who(recordId), { kind: "agent", id: recordId })
  assert.deepEqual(entry.starter.rows, [
    { recordKind: "agent", access: "write", asksFirst: false },
    { recordKind: "agent_brief", access: "write", asksFirst: true },
    { recordKind: "agent_routines", access: "write", asksFirst: true },
    { recordKind: "agent_memory", access: "write", asksFirst: false },
  ])
})

test("the agent entry marks history read-only and never grants starter writes on read-only parts", () => {
  const entry = recordKindEntry("agent")
  assert.ok(entry?.starter)
  assert.deepEqual(entry.readOnly, ["agent_history"])
  assert.equal(entry.readOnlyRefusal, "Not supported yet. An agent's history can only be read.")
  assert.ok(entry.starter.rows.every((row) => !entry.readOnly.includes(row.recordKind)))
})

test("the MCP catalog gates record permissions alongside personal agents", () => {
  const unrelated = { path: "/v1/permissions" }
  const catalog = [
    { path: "/v1/record-permissions" },
    { path: "/v1/record-permissions/{permissionId}" },
    { path: "/v1/record-permissions/reset" },
    { path: "/v1/personal-agents/{id}" },
    unrelated,
  ]
  assert.deepEqual(filterPersonalAgents(catalog, false), [unrelated])
  assert.deepEqual(filterPersonalAgents(catalog, true), catalog)
})
