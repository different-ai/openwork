import { test } from "node:test"
import assert from "node:assert/strict"
import { setup } from "./setup.mjs"

const fixture = async () => ({ text: "Short test transcript" })
const input = { clip: Buffer.concat([Buffer.from("1a45dfa3", "hex"), Buffer.alloc(70)]).toString("base64") }
const action = "dictation.transcribe@1"

test("install a server provider separately, pass through member limits and deduplicate retries", async t => {
  const host = await setup({ fixture, limit: 3 })
  t.after(host.close)
  const reply = await host.invoke(action, input, "take1")
  assert.equal(reply.text, "Short test transcript")
  assert.deepEqual(await host.invoke(action, input, "take1"), reply)
  await assert.rejects(host.invoke(action, input, "take2"), { code: "budget" })
  const usage = await host.usage()
  assert.equal(usage.spent, 3)
  assert.equal(usage.reserved, 0)
  assert.deepEqual(host.clips, [74])
  assert.deepEqual(usage.charges, [{
    operation: reply.operation, member: "seller", actor: "seller", app: "workspace", provider: "transcriber",
    status: "settled", cents: 3, mode: "voice",
  }])
  host.uninstall()
  await assert.rejects(host.invoke(action, input, "take3"), { code: "unavailable" })
  assert.equal((await host.usage()).spent, 3)
  assert.equal((await host.invoke("sales.board@1", {})).member, "seller")
})

test("UI and visits work with no transcriber, regardless of the selected app", async t => {
  const host = await setup()
  t.after(host.close)
  assert.equal(host.binding.provider, null)
  await assert.rejects(host.invoke(action, input), { code: "missing_permission" })
  const row = await host.invoke("sales.log@1", { customer: "Garden Room", outcome: "Interested", note: "Bring samples" })
  const request = { key: row.key, revision: row.revision }
  assert.equal((await host.invoke("sales.board@1", {})).rows[0].value.note, "Bring samples")
  await assert.rejects(host.invoke("sales.approve@1", request), { code: "access_denied" })
  await assert.rejects(host.invoke("sales.approve@1", { ...request, app: "office" }), { code: "invalid" })
  host.authorizeReviewer(true)
  await host.invoke("sales.approve@1", request)
  await assert.rejects(host.invoke("sales.approve@1", request), { code: "stale_record" })
  host.revoke()
  await assert.rejects(host.invoke("sales.board@1", {}), { code: "revoked" })
})
