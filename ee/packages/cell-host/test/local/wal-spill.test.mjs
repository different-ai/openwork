import assert from "node:assert/strict"
import test from "node:test"
import { fleet, needs, response, text } from "./fixture/harness.mjs"

test("cluster commits a large attachment write that revisits a spilled page", {
  skip: await needs("WORKERD_BIN", "RUSTFS_BIN"), timeout: 75_000,
}, async t => {
  const f = await fleet(t)
  await f.deploy()
  await f.node(18911)
  // SQLite rewrites WAL frame checksums after the page cache spills (workerd#8275).
  const commit = await response(18911, "/spill", { method: "POST", signal: AbortSignal.timeout(30_000) })
  assert.equal(commit.status, 200, await commit.text())
  assert.deepEqual(JSON.parse(await text(18911, "/spill-summary")), {
    chunks: 1024, bytes: 1023 * 8192 + 2, first: "CAFE",
  })
})
