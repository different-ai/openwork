import assert from "node:assert/strict"
import { test } from "node:test"
import { createHash } from "node:crypto"
import { createExternalMcpOAuthState, resolveExternalMcpOAuthState } from "../src/capability-sources/external-mcp-oauth-state.js"

function repository() {
  const rows = new Map<string, { value: string; expiresAt: Date }>()
  return {
    rows,
    async save(id: string, value: string, expiresAt: Date) { rows.set(id, { value, expiresAt }) },
    async read(id: string, now: Date) {
      const row = rows.get(id)
      return row && row.expiresAt > now ? row.value : null
    },
  }
}
const now = new Date("2026-01-01T00:00:00Z")

test("provider state stays short even when signed routing state exceeds 1 KiB", async () => {
  const store = repository()
  const signed = `${"a".repeat(2048)}.signature`
  const state = await createExternalMcpOAuthState(signed, store, now)
  assert.match(state, /^mcp\.[A-Za-z0-9_-]{43}$/)
  assert.ok(state.length <= 128)
  assert.ok(!state.includes(signed))
  assert.equal(await resolveExternalMcpOAuthState(state, store, now), signed)
  assert.ok(!store.rows.has(state))
  assert.equal(store.rows.get(createHash("sha256").update(state).digest("hex"))?.value, signed)
})

test("unknown, altered and expired handles fail closed", async () => {
  const store = repository()
  const state = await createExternalMcpOAuthState("signed.payload", store, now)
  assert.equal(await resolveExternalMcpOAuthState(state.slice(0, -1) + "!", store, now), null)
  assert.equal(await resolveExternalMcpOAuthState("mcp." + "z".repeat(43), store, now), null)
  assert.equal(await resolveExternalMcpOAuthState(state, store, new Date(now.getTime() + 600_000)), null)
})

test("legacy signed callbacks still reach signature validation without storage reads", async () => {
  const store = { async read() { throw new Error("legacy callback must not use handle storage") } }
  assert.equal(await resolveExternalMcpOAuthState("legacy.signature", store, now), "legacy.signature")
})

test("confirmation can reread routing state before authorization completion", async () => {
  const store = repository()
  const state = await createExternalMcpOAuthState("signed.payload", store, now)
  assert.equal(await resolveExternalMcpOAuthState(state, store, now), "signed.payload")
  assert.equal(await resolveExternalMcpOAuthState(state, store, now), "signed.payload")
})

test("storage failure never releases an unpersisted handle", async () => {
  await assert.rejects(createExternalMcpOAuthState("signed.payload", { async save() { throw new Error("unavailable") } }, now), /unavailable/)
})
