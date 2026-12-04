import test from "node:test"
import assert from "node:assert/strict"
import { guard, orphanCount } from "./workerd-backup.mjs"
import { drillTarget } from "./workerd-restore-drill.mjs"
const id = "a".repeat(64)
test("guard the wake-up budget before exporting any cells", () => {
  guard([id], 1)
  for (const ids of [[], [id, "b".repeat(64)], ["not an id"]]) assert.throws(() => guard(ids, 1))
  for (const limit of [0, -1, Infinity, 1.5]) assert.throws(() => guard([id], limit))
})
test("each object with a log or snapshot must have its own leader, in its namespace", () => {
  const prefix = "workerd/artifact/",
    root = `${prefix}v1/do/namespace/${id}/`
  const keys = [
    root + "log/session/frame",
    root + "snapshot/session/frame",
    "other/" + root + "leader.json",
    root.replace("namespace", "other") + "leader.json",
  ]
  assert.equal(orphanCount(keys, prefix), 1)
  assert.equal(orphanCount([...keys, root + "leader.json"], prefix), 0)
})
test("each drill owns one new scratch prefix; the caller cannot name a destination prefix", () => {
  const a = drillTarget("scratch-bucket")
  assert.match(a, /^s3:\/\/scratch-bucket\/workerd-drills\/[a-f\d-]{36}$/)
  assert.notEqual(a, drillTarget("scratch-bucket"))
  assert.throws(() => drillTarget("bucket/workerd/runner"))
})
