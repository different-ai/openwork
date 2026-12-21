import assert from "node:assert/strict"
import test from "node:test"
import { REPO, runRollback } from "./rollback.mjs"

function release(tag) {
  return { tag_name: tag, draft: false, prerelease: false, assets: [{ name: "latest.yml" }] }
}

function fixture(t, latestTag = "v0.18.80") {
  const releases = ["v0.18.81", "v0.18.80", "v0.18.79", "v0.18.78"].map(release)
  const logs = t.mock.method(console, "log", () => {})
  const gh = t.mock.fn(args => {
    if (args.includes(`repos/${REPO}/releases/latest`)) return JSON.stringify(release(latestTag))
    if (args.includes("--paginate")) return JSON.stringify([releases])
    assert.fail("Rollback must not modify a release")
  })
  return { gh, output: () => logs.mock.calls.map(call => call.arguments.join(" ")).join("\n") }
}

for (const args of [[], ["--execute"], ["--execute", "--keep-bad-listed"]]) {
  test(`rejects an incompatible Desktop rollback in ${args.join(" ") || "dry-run"} mode`, t => {
    const { gh, output } = fixture(t)
    assert.throws(() => runRollback(["--bad", "v0.18.80", ...args], { gh }), /v0\.18\.79 cannot read remote session journals/)
    assert.match(output(), /Ordinary stable Desktop updates reject older versions before downloading/)
    assert.match(output(), /Explicit recovery downgrades, manual reinstalls, and MDM deployments can install older builds on existing profiles/)
    assert.match(output(), /blocks repointing Latest across the incompatible journal boundary/)
    assert.equal(gh.mock.callCount(), 2)
  })
}

test("checks the current Latest even when the operator pins an older bad release", t => {
  const { gh } = fixture(t, "v0.18.81")
  assert.throws(() => runRollback(["--bad", "v0.18.79"], { gh }), /v0\.18\.78 cannot read remote session journals/)
  assert.equal(gh.mock.callCount(), 2)
})

test("a compatible target still produces a dry run and never recommends retagging old code", t => {
  const { gh, output } = fixture(t, "v0.18.81")
  const result = runRollback(["--bad", "v0.18.81"], { gh })
  assert.equal(result.target.tag_name, "v0.18.80")
  assert.equal(result.execute, false)
  assert.equal(gh.mock.callCount(), 2)
  assert.match(output(), /can read journals written by the newest shipped Desktop build/)
  assert.doesNotMatch(output(), /git tag|never downgrade/)
})
