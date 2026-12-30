import assert from "node:assert/strict"
import test from "node:test"
import { moveWebHistory, ownerFingerprint, parseMove, type MoveDependencies } from "../src/web-move/move.js"

const actor = { organizationId: "org_fixture", userId: "usr_fixture" }
const owner = ownerFingerprint(actor)
const digest = "a".repeat(64)
const inspection = { sessions: 4, messages: 9, attachments: 2, digest, imported: 0, verified: 0 }
const copy = ["copy", "--owner", owner, "--expect", digest, "--apply"]

function fixture(changes: Partial<MoveDependencies> = {}) {
  const events: string[] = []
  const run = (args = copy) => moveWebHistory(parseMove(args), {
    withSource: async (id, visit) => {
      assert.equal(id, owner)
      events.push("reserve")
      try {
        return await visit({
          ...actor, stoppedAtMs: 100, databases: ["/tmp/fixture.db"],
          check: async () => { events.push("check") },
          backup: async () => { events.push("backup") },
        })
      } finally { events.push("release") }
    },
    transfer: async input => {
      events.push(input.mode)
      assert.equal(input.stoppedAtMs, 100)
      assert.deepEqual(input.databases, ["/tmp/fixture.db"])
      assert.equal(input.userId, actor.userId)
      assert.equal(input.organizationId, actor.organizationId)
      if (input.mode === "inspect") return inspection
      assert.equal(input.expectedDigest, digest)
      return { ...inspection, imported: input.mode === "copy" ? 4 : 0, verified: 4 }
    },
    ...changes,
  })
  return { events, run }
}

test("a move always addresses exactly one owner and requires an inspected source before applying", () => {
  for (const args of [[], ["inspect"], ["inspect", "--owner", "*"], copy.slice(0, 3).concat("--apply"),
    copy.concat("--owner", owner), copy.concat("--all"), copy.concat("--apply"), ["purge", "--owner", owner],
    ["inspect", "--owner", owner, "--apply"], ["verify", "--owner", owner]]) {
    assert.throws(() => parseMove(args))
  }
  assert.notEqual(owner, ownerFingerprint({ ...actor, organizationId: "org_other" }))
  assert.notEqual(owner, ownerFingerprint({ ...actor, userId: "usr_other" }))
})

test("preview never imports, copy verifies against a new destination read and releases the computer", async () => {
  const preview = fixture()
  assert.equal((await preview.run(copy.slice(0, -1))).mode, "inspect")
  assert.deepEqual(preview.events, ["reserve", "inspect", "check", "release"])
  const move = fixture()
  assert.deepEqual(await move.run(), { ...inspection, imported: 4, verified: 4, mode: "copy" })
  assert.deepEqual(move.events, ["reserve", "inspect", "check", "backup", "check", "copy", "verify", "check", "release"])
  const verify = fixture()
  assert.equal((await verify.run(["verify", "--owner", owner, "--expect", digest])).verified, 4)
  assert.deepEqual(verify.events, ["reserve", "inspect", "check", "verify", "check", "release"])
})

test("a changed source or mismatched ownership fails before any destination write", async () => {
  const moved = fixture()
  await assert.rejects(moved.run(copy.map(value => value === digest ? "b".repeat(64) : value)), /source_changed/)
  assert.equal(moved.events.includes("copy"), false)
  const wrong = fixture({ withSource: async (_id, visit) => visit({ ...actor, userId: "usr_other", stoppedAtMs: 100, databases: [],
    check: async () => {}, backup: async () => {} }) })
  await assert.rejects(wrong.run(), /owner_mismatch/)
  assert.deepEqual(wrong.events, [])
})

test("a partial or divergent read-back never counts as a successful move", async () => {
  for (const change of [{ messages: 10 }, { sessions: 3 }, { attachments: 0 }, { verified: 3 }, { digest: "b".repeat(64) }]) {
    const { events, run } = fixture({ transfer: async ({ mode }) => mode === "verify" ? { ...inspection, verified: 4, ...change } : inspection })
    await assert.rejects(run(), /verification_failed/)
    assert.equal(events.at(-1), "release")
  }
})

import { withStoppedComputer } from "../src/web-move/computer.js"

test("only the original stopped or archived computer wakes, then returns to rest even on failure", async () => {
  for (const state of ["running", "stopped", "archived", "starting", "missing"] as const) {
    const events: string[] = []
    const ref = { providerId: "daytona", ref: { sandboxId: "existing" } }
    const handle = { ref, state, region: null, observedAt: 1 }
    const calls = {
      get: async () => handle,
      start: async () => { events.push("start") },
      inspect: async () => ({ ...handle, state: "running" as const }),
      stop: async () => { events.push("stop") },
    }
    await assert.rejects(withStoppedComputer(calls, ref, async () => {}, async () => {
      events.push("visit")
      throw new Error("interrupted")
    }))
    assert.deepEqual(events, ["stopped", "archived"].includes(state) ? ["start", "visit", "stop"] : [])
  }
})

test("refuses a replacement and never stops a computer it no longer holds", async () => {
  const ref = { providerId: "daytona", ref: { sandboxId: "source" } }
  const handle = { ref, state: "stopped" as const, region: null, observedAt: 1 }
  const calls = {
    get: async () => handle, start: async () => {}, stop: async () => { assert.fail("no longer ours") },
    inspect: async () => ({ ...handle, state: "running" as const }),
  }
  await assert.rejects(withStoppedComputer(calls, { ...ref, ref: { sandboxId: "replacement" } },
    async () => {}, async () => {}), /computer_changed/)
  let lost = false
  await assert.rejects(withStoppedComputer(calls, ref, async () => {
    if (lost) throw new Error("lease_lost")
  }, async () => { lost = true }), /lease_lost/)
})

test("operator handoff requires a complete verified copy and happens under the same lease", async () => {
  const wait = copy.concat("--await-switch")
  assert.throws(() => parseMove(copy.slice(0, -1).concat("--await-switch")))
  assert.throws(() => parseMove(["verify", "--owner", owner, "--expect", digest, "--await-switch"]))
  const { run, events } = fixture({
    awaitSwitch: async (who, counts) => {
      assert.deepEqual(who, actor)
      assert.equal(counts.verified, inspection.sessions)
      events.push("ready")
    },
  })
  await run(wait)
  assert.deepEqual(events.slice(-5), ["verify", "check", "ready", "check", "release"])
  const failed = fixture({
    awaitSwitch: async () => assert.fail("must not switch"),
    transfer: async () => ({ ...inspection, verified: 0 }),
  })
  await assert.rejects(failed.run(wait), /verification_failed/)
  await assert.rejects(fixture().run(wait), /switch_unavailable/)
})

test("a reviewed alternate history policy must be carried through every phase and counted on verification", async () => {
  const inputs: string[] = []
  const probe = (drift = false) => fixture({ transfer: async input => {
    inputs.push(input.divergentHistory ?? "refuse")
    return { ...inspection, verified: 4, legacyBranches: drift && input.mode === "verify" ? 0 : 1, reconciled: 7 }
  } })
  const args = copy.concat("--preserve-divergent")
  await probe().run()
  assert.deepEqual(inputs.splice(0), ["refuse", "refuse", "refuse"])
  assert.equal((await probe().run(args)).legacyBranches, 1)
  assert.deepEqual(inputs, ["preserve", "preserve", "preserve"])
  await assert.rejects(probe(true).run(args), /verification_failed/)
  assert.throws(() => parseMove(args.concat("--preserve-divergent")))
})
