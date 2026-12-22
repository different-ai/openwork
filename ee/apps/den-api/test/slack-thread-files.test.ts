import assert from "node:assert/strict"
import { test } from "node:test"
import { attachThreadFile, type ThreadFileDeps } from "../src/slack-uploads/thread-file.js"

const origin = { sessionId: "s", teamId: "T1", channelId: "C1", threadTs: "1.2", slackUserId: "U1", request: "Attach it here" }
function fixture(name = "chart.png") {
  const bytes = name.endsWith(".png") ? Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/w8AAgMBApWH3GAAAAAASUVORK5CYII=", "base64") : Buffer.from("day,count\nMon,1")
  const calls: string[] = []
  const keys = new Set<string>()
  const deps: ThreadFileDeps = {
    list: async (id) => id === "s" ? [{ id: "result", name, size: bytes.length, mediaType: name.endsWith(".png") ? "image/png" : "text/csv", source: "agent" }] : [],
    download: async () => new Response(new Uint8Array(bytes)),
    identity: async () => ({ team_id: "T1", user_id: "U1" }),
    claim: async (key) => { if (keys.has(key)) return false; keys.add(key); return true },
    upload: async (file, destination) => {
      assert.deepEqual(Buffer.from(file.bytes), bytes)
      assert.equal(destination.threadTs, "1.2")
      assert.equal(destination.channelId, "C1")
      calls.push(file.name)
      return { ok: true, files: [{ id: "F1", name, size: bytes.length }] }
    },
  }
  return { deps, calls }
}

for (const name of ["chart.png", "report.csv"]) test(`attach the existing ${name} only after confirmation, once in the parent thread`, async () => {
  const { deps, calls } = fixture(name)
  const first = await attachThreadFile(origin, "result", deps)
  assert.ok("confirmation" in first)
  assert.equal(calls.length, 0)
  const approved = { ...origin, request: first.confirmation }
  const result = await attachThreadFile(approved, "result", deps)
  assert.ok("files" in result)
  assert.equal(result.files[0].id, "F1")
  assert.equal(result.threadTs, "1.2")
  assert.equal((await attachThreadFile(approved, "result", deps)).uploaded, false)
  assert.deepEqual(calls, [name])
})

test("unrelated, substituted and user-provided files are never shared", async () => {
  const { deps, calls } = fixture()
  const first = await attachThreadFile(origin, "result", deps)
  assert.ok("confirmation" in first)
  const approved = { ...origin, request: first.confirmation }
  for (const change of [{ sessionId: "other" }, { teamId: "other" }, { slackUserId: "other" }, { threadTs: "2.3" }]) {
    assert.equal((await attachThreadFile({ ...approved, ...change }, "result", deps)).uploaded, false)
  }
  const [file] = await deps.list("s")
  assert.equal((await attachThreadFile(approved, "result", { ...deps, list: async () => [{ ...file, source: "user" }] })).uploaded, false)
  assert.equal((await attachThreadFile(approved, "result", { ...deps, download: async () => new Response("other") })).uploaded, false)
  assert.equal(calls.length, 0)
})

test("uncertain completion keeps the reservation and offers no second upload", async () => {
  const { deps } = fixture()
  const first = await attachThreadFile(origin, "result", deps)
  assert.ok("confirmation" in first)
  let attempts = 0
  deps.upload = async () => {
    attempts++
    return { ok: false, stage: "complete", code: "request_timeout", outcome: "unknown" }
  }
  const approved = { ...origin, request: first.confirmation }
  assert.partialDeepStrictEqual(await attachThreadFile(approved, "result", deps), { uploaded: false, outcome: "unknown", retryable: false })
  assert.equal((await attachThreadFile(approved, "result", deps)).uploaded, false)
  assert.equal(attempts, 1)
})
