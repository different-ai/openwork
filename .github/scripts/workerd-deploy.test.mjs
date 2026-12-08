import assert from "node:assert/strict"
import test from "node:test"
import { baseFor, selected, verifyRestart, consistentToken, artifactFleetToken, pinnedBuild, checkServingLogs } from "./workerd-deploy.mjs"
import { fleetBucket, origin } from "./workerd-ops.mjs"
const version = "a".repeat(64),
  commit = "b".repeat(40),
  live = { version, revision: 7 }
const record = { ...live, commit, status: "verified" }
test("only the matching fleet prefix and plain TLS origin are accepted", () => {
  assert.equal(fleetBucket("runner", "s3://test/workerd/runner"), "test")
  for (const uri of [
    "s3://test",
    "s3://test/fleet",
    "s3://test/workerd/artifact",
    "s3://test/workerd/runner/../fleet",
    "s3://test/workerd/runner/",
  ])
    assert.throws(() => fleetBucket("runner", uri))
  for (const u of ["http://example.test", "https://a:b@example.test", "https://example.test/a"])
    assert.throws(() => origin(u))
})
test("first publish or confirmed live source only; pending and unknown are not compatibility bases", () => {
  assert.equal(baseFor(null, null), "")
  assert.deepEqual(selected({ format: 1, revision: 7, deployments: { worker: { version } } }, "worker"), live)
  assert.throws(() => selected({ format: 1, revision: 8, deployments: {} }, "worker"))
  assert.equal(baseFor(live, record), commit)
  for (const r of [
    null,
    { ...record, status: "pending" },
    { ...record, revision: 1 },
    { ...record, version: commit },
    { ...record, commit: "HEAD" },
  ])
    assert.throws(() => baseFor(live, r))
})
test("a catalog switch or old, missing or draining lease prevents rollout confirmation", () => {
  const pending = { ...record, status: "pending", nodes: ["old"] }
  const nodes = ["a", "b"].map((id) => ({ id, fresh: true, draining: false }))
  const verify = (n = nodes, r = pending, v = version) => verifyRestart(live, r, v, n, 2)
  verify()
  assert.throws(() => verify(nodes.slice(1)))
  for (const overrides of [{ id: "old" }, { draining: true }, { fresh: false }])
    assert.throws(() => verify([nodes[0], { ...nodes[1], ...overrides }]))
  assert.throws(() => verify(nodes, record))
  assert.throws(() => verify(nodes, pending, "c".repeat(64)))
})
test("the expected digest must appear in each current instance's own latest startup record", async () => {
  const input = {
    instances: [{ id: "a" }, { id: "b" }],
    service: "srv-fixture",
    ownerId: "fixture",
    since: "2026-12-01T00:00:00Z",
    script: "app",
    version,
  }
  const logs =
    (bad = {}) =>
    async (path, params) => ({
      logs: [
        {
          message: `cluster: serving deployment \"app\" at version ${version}`,
          labels: [{ name: "instance", value: params.instance }],
          ...(params.instance === "b" ? bad : {}),
        },
      ],
    })
  await checkServingLogs(input, logs())
  await assert.rejects(checkServingLogs(input, logs({ labels: [{ name: "instance", value: "a" }] })))
  await assert.rejects(
    checkServingLogs(input, logs({ message: "cluster: serving deployments from catalog revision 2" })),
  )
  await assert.rejects(checkServingLogs(input, async () => ({ logs: [] })))
})
test("Render build and both Den token spellings must agree before publication", () => {
  const cmd = "curl https://github.com/cloudflare/workerd/releases/download/v1.20261202.1/workerd-linux-64.gz"
  pinnedBuild(cmd, "1.20261202.1")
  assert.throws(() => pinnedBuild(cmd, "1.1.0"))
  assert.throws(() => pinnedBuild("workerd latest", "1.1.0"))
  const token = "fixture".repeat(5)
  assert.equal(consistentToken(token, token, undefined), token)
  assert.equal(consistentToken(token, undefined, token), token)
  assert.throws(() => consistentToken(token, token, token + "x"))
  assert.throws(() => consistentToken(token, null, null))
})

test("a dedicated workerd bearer must match even if the service matches Den's primary bearer", async () => {
  const secondary = "secondary".repeat(3)
  const primary = "primary".repeat(4)
  const read = async (key) => {
    assert.equal(key, "DEN_ARTIFACT_STORAGE_WORKERD_TOKEN")
    return secondary
  }
  assert.equal(await artifactFleetToken(secondary, read), secondary)
  await assert.rejects(artifactFleetToken(primary, read), /does not match DEN_ARTIFACT_STORAGE_WORKERD_TOKEN/u)
  await assert.rejects(artifactFleetToken("short", async () => "short"))
})

test("without a dedicated bearer the workerd fleet still checks Den's primary token spellings", async () => {
  const primary = "primary".repeat(4)
  const read = (settings) => (key) => settings[key]
  for (const key of ["DEN_ARTIFACT_STORAGE_CELL_TOKEN", "DEN_ARTIFACT_STORAGE_CELLD_TOKEN"]) {
    assert.equal(await artifactFleetToken(primary, read({ [key]: primary })), primary)
  }
  await assert.rejects(artifactFleetToken(primary, read({})))
  await assert.rejects(artifactFleetToken(primary, read({ DEN_ARTIFACT_STORAGE_CELL_TOKEN: primary, DEN_ARTIFACT_STORAGE_CELLD_TOKEN: "different" })))
})
