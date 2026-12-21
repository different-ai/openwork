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

const workerd = { ...defaults, backend: "workerd", workerdUrl: "https://storage.example.test/", workerdToken: "w".repeat(24) }

test("workerd is independently configurable, including an upgrade from a dual-host deployment", () => {
  const expected = { kind: "workerd", url: "https://storage.example.test", token: workerd.workerdToken }
  assert.deepEqual(resolveArtifactStorageConfig(workerd).backend, expected)
  assert.deepEqual(resolveArtifactStorageConfig({ ...workerd, backend: undefined }).backend, expected)
  const upgraded = resolveArtifactStorageConfig({ ...celld, workerdUrl: workerd.workerdUrl, workerdToken: workerd.workerdToken, cellUrl: "https://old.test", celldUrl: undefined })
  assert.deepEqual(upgraded.backend, expected)
  assert.equal(upgraded.legacyCelld?.url, "https://old.test")
  assert.equal(resolveArtifactStorageConfig({ ...workerd, cellUrl: "https://old.test" }).legacyCelld, undefined)
  assert.throws(() => resolveArtifactStorageConfig(celld), /needs DEN_ARTIFACT_STORAGE_WORKERD_URL/u)
  assert.throws(() => resolveArtifactStorageConfig({ ...workerd, backend: "celld", celldUrl: workerd.workerdUrl, celldToken: celld.celldToken }), /must differ/u)
  assert.throws(() => resolveArtifactStorageConfig({ ...workerd, backend: "celld", cellUrl: "https://other.test", celldUrl: celld.celldUrl }), /must match/u)
})

test("workerd requires a complete credential pair and a valid HTTP origin", () => {
  for (const input of [{ workerdUrl: undefined }, { workerdToken: " " }, { workerdToken: "short" }, { workerdUrl: "/storage" }, { workerdUrl: "file:///storage" }, { workerdUrl: "http://user@host" }, { workerdUrl: "http://host/?key=value" }, { workerdUrl: "http://host/#section" }]) {
    assert.throws(() => resolveArtifactStorageConfig({ ...workerd, ...input }), /DEN_ARTIFACT_STORAGE_WORKERD_/u)
  }
})

test("local is available only in dev mode", () => {
  const local = { ...defaults, backend: "local", localDir: " .runtime/storage " }
  const config = resolveArtifactStorageConfig(local)
  assert.equal(config.backend, null)
  assert.match(config.unavailableReason ?? "", /refused outside dev mode\. Use workerd instead/u)
  assert.deepEqual(resolveArtifactStorageConfig({ ...local, devMode: true }).backend, { kind: "local", directory: path.resolve(".runtime/storage") })
})

test("rejects unknown backend names", () => {
  assert.throws(() => resolveArtifactStorageConfig({ ...defaults, backend: "sqlite" }), /must be workerd or local/u)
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
