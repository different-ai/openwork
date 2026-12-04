import assert from "node:assert/strict"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { resolveArtifactStorageConfig } from "../src/mcp-app-storage/config.js"

const defaults = {
  backend: undefined,
  localDir: undefined,
  celldUrl: undefined,
  celldToken: undefined,
  maxBytes: undefined,
  maxRows: undefined,
  devMode: false,
}
const celld = { ...defaults, backend: " celld ", celldUrl: "https://storage.example.test/", celldToken: "t".repeat(24) }

test("development defaults to local files under the system temp directory", () => {
  const config = resolveArtifactStorageConfig({ ...defaults, devMode: true })
  assert.deepEqual(config.backend, { kind: "local", directory: path.join(os.tmpdir(), "openwork-den-artifact-storage") })
  assert.equal(config.maxBytes, 20 * 1024 * 1024)
  assert.equal(config.maxRows, 10_000)
})

test("production with no backend is unavailable with a reason", () => {
  const config = resolveArtifactStorageConfig(defaults)
  assert.equal(config.backend, null)
  assert.match(config.unavailableReason ?? "", /DEN_ARTIFACT_STORAGE_BACKEND is not set/u)
})

test("celld requires a token of at least 24 characters and an absolute HTTP(S) URL", () => {
  assert.deepEqual(resolveArtifactStorageConfig(celld).backend, { kind: "celld", url: "https://storage.example.test", token: celld.celldToken })
  assert.equal(resolveArtifactStorageConfig({ ...celld, celldUrl: "http://localhost:9876" }).backend?.kind, "celld")
  assert.throws(() => resolveArtifactStorageConfig({ ...celld, celldUrl: undefined }), /needs.*URL.*TOKEN/u)
  assert.throws(() => resolveArtifactStorageConfig({ ...celld, celldToken: " " }), /needs.*URL.*TOKEN/u)
  assert.throws(() => resolveArtifactStorageConfig({ ...celld, celldToken: "t".repeat(23) }), /at least 24/u)
  for (const celldUrl of ["/storage", "file:///storage", "ftp://storage.example.test"]) {
    assert.throws(() => resolveArtifactStorageConfig({ ...celld, celldUrl }), /absolute http or https/u)
  }
})

test("neutral and legacy settings identify the same backend, separately for URL and token", () => {
  const cellUrl = celld.celldUrl
  const cellToken = celld.celldToken
  const expected = resolveArtifactStorageConfig(celld)
  for (const settings of [{ cellUrl, cellToken }, { cellUrl, celldToken: cellToken }, { celldUrl: cellUrl, cellToken }, { ...celld, cellUrl, cellToken }]) {
    assert.deepEqual(resolveArtifactStorageConfig({ ...defaults, backend: "celld", ...settings }), expected)
  }
  assert.throws(() => resolveArtifactStorageConfig({ ...celld, cellUrl: "https://other.test" }), { message: "DEN_ARTIFACT_STORAGE_CELL_URL and DEN_ARTIFACT_STORAGE_CELLD_URL must match when both are set." })
  assert.throws(() => resolveArtifactStorageConfig({ ...defaults, cellUrl, celldUrl: "https://other.test" }), /DEN_ARTIFACT_STORAGE_CELL_URL and DEN_ARTIFACT_STORAGE_CELLD_URL must match/u)
  assert.throws(() => resolveArtifactStorageConfig({ ...celld, cellToken: "another-token" }), { message: "DEN_ARTIFACT_STORAGE_CELL_TOKEN and DEN_ARTIFACT_STORAGE_CELLD_TOKEN must match when both are set." })
  assert.throws(() => resolveArtifactStorageConfig({ ...celld, cellUrl: "bad", celldUrl: "bad" }), /DEN_ARTIFACT_STORAGE_CELL_URL must be an absolute/u)
  assert.throws(() => resolveArtifactStorageConfig({ ...celld, celldToken: undefined, cellToken: "short" }), /DEN_ARTIFACT_STORAGE_CELL_TOKEN must contain/u)
  assert.throws(() => resolveArtifactStorageConfig({ ...celld, celldToken: "short" }), /DEN_ARTIFACT_STORAGE_CELLD_TOKEN must contain/u)
})

test("celld rejects credentials, query strings and fragments", () => {
  for (const celldUrl of ["http://user@host", "http://:password@host", "http://host/?key=value", "http://host/#section", "http://host/?", "http://host/#"]) {
    assert.throws(() => resolveArtifactStorageConfig({ ...celld, celldUrl }), /DEN_ARTIFACT_STORAGE_CELLD_URL must not contain credentials, a query string, or a fragment/u)
  }
  assert.equal(resolveArtifactStorageConfig({ ...celld, celldUrl: "http://host/storage%3F%23" }).backend?.kind, "celld")
})

test("a second HTTP host needs a distinct normalized URL and its own valid bearer", () => {
  const workerdUrl = "https://workerd.example.test/"
  const workerdToken = "w".repeat(24)
  const workerdSince = "2026-12-04T08:01:02.123-08:00"
  const settings = { workerdUrl, workerdToken, workerdSince }
  assert.equal(resolveArtifactStorageConfig(celld).workerd, undefined)
  for (const since of [workerdSince, "2026-12-04T17:01:02.123+01:00", "2026-12-04T16:01:02.123Z"]) {
    assert.deepEqual(resolveArtifactStorageConfig({ ...celld, ...settings, workerdSince: since }).workerd, { kind: "workerd", url: "https://workerd.example.test", token: workerdToken, since: new Date("2026-12-04T16:01:02.123Z") })
  }
  for (const partial of [{ workerdUrl }, { workerdToken }, { workerdSince }, { workerdUrl, workerdSince }, { workerdToken, workerdSince }, { workerdUrl, workerdToken }]) {
    assert.throws(() => resolveArtifactStorageConfig({ ...celld, ...partial }), /DEN_ARTIFACT_STORAGE_WORKERD_URL, DEN_ARTIFACT_STORAGE_WORKERD_TOKEN and DEN_ARTIFACT_STORAGE_WORKERD_SINCE must be set together/u)
  }
  for (const since of ["2026-12-04", "2026-12-04T08:00:00", "12/04/2026", "2026-02-29T00:00:00Z", "2026-04-31T00:00:00Z", "2026-12-04T24:00:00Z", "2026-12-04T08:00:00+25:00", "2026-12-04T08:00:00+01:60"]) {
    assert.throws(() => resolveArtifactStorageConfig({ ...celld, ...settings, workerdSince: since }), /DEN_ARTIFACT_STORAGE_WORKERD_SINCE must be an ISO/u)
  }
  for (const backend of [undefined, "local"]) assert.throws(() => resolveArtifactStorageConfig({ ...defaults, ...settings, backend }), /requires an available primary/u)
  assert.equal(resolveArtifactStorageConfig({ ...defaults, ...settings, devMode: true }).backend?.kind, "local")
  for (const url of ["bad", "ftp://host", "https://user@host", "https://host/#x"]) {
    assert.throws(() => resolveArtifactStorageConfig({ ...celld, ...settings, workerdUrl: url }), /DEN_ARTIFACT_STORAGE_WORKERD_URL must/u)
  }
  assert.throws(() => resolveArtifactStorageConfig({ ...celld, ...settings, workerdToken: "short" }), /DEN_ARTIFACT_STORAGE_WORKERD_TOKEN must contain/u)
  assert.throws(() => resolveArtifactStorageConfig({ ...celld, ...settings, workerdUrl: "https://STORAGE.example.test:443//" }), /must differ/u)
})

test("local is available only in dev mode", () => {
  const local = { ...defaults, backend: "local", localDir: " .runtime/storage " }
  const config = resolveArtifactStorageConfig(local)
  assert.equal(config.backend, null)
  assert.match(config.unavailableReason ?? "", /refused outside dev mode\. Use celld instead/u)
  assert.deepEqual(resolveArtifactStorageConfig({ ...local, devMode: true }).backend, { kind: "local", directory: path.resolve(".runtime/storage") })
})

test("rejects unknown backend names", () => {
  assert.throws(() => resolveArtifactStorageConfig({ ...defaults, backend: "sqlite" }), /must be celld or local/u)
})

test("parses limits and rejects fractions, non-numbers, zero and values over their maxima", () => {
  const bounds = resolveArtifactStorageConfig({ ...defaults, maxBytes: " 1073741824 ", maxRows: " 1000000 " })
  assert.equal(bounds.maxBytes, 1_073_741_824)
  assert.equal(bounds.maxRows, 1_000_000)
  assert.equal(resolveArtifactStorageConfig({ ...defaults, maxBytes: "1", maxRows: "1" }).maxBytes, 1)
  for (const value of ["1.5", "no", "Infinity", "0", "-1", "1073741825"]) {
    assert.throws(() => resolveArtifactStorageConfig({ ...defaults, maxBytes: value }), /DEN_ARTIFACT_STORAGE_MAX_BYTES must be a whole number/u)
  }
  for (const value of ["1.5", "no", "Infinity", "0", "-1", "1000001"]) {
    assert.throws(() => resolveArtifactStorageConfig({ ...defaults, maxRows: value }), /DEN_ARTIFACT_STORAGE_MAX_ROWS must be a whole number/u)
  }
})
