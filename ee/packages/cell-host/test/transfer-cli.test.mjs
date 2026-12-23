import test from "node:test"
import assert from "node:assert/strict"
import { argumentsFor, parseIds } from "../src/transfer/client.mjs"

const a = "a".repeat(64),
  b = "b".repeat(64)
test("inventory deduplicates case-insensitively, preserving first occurrence", () => {
  assert.deepEqual(parseIds(`\r\n# comment\r\n Sample:${a.toUpperCase()} \r\n${a}\n${b}\n`), [a, b])
  for (const bad of ["x", "bad id:" + a, a + " extra", "Sample::" + a])
    assert.throws(() => parseIds(`\n${bad}`), /line 2/)
  assert.throws(() => parseIds("# no ids"), /No cell ids/)
})
const from = ["--from", "https://from.test", "--from-token-env", "FROM"],
  to = ["--to", "https://to.test", "--to-token-env", "TO"],
  ids = ["--ids-file", "ids"]
test("command-specific options are checked before transfer", () => {
  assert.equal(argumentsFor(["copy", ...from, ...to, ...ids, "--replace", "--json"]).concurrency, 2)
  assert.equal(argumentsFor(["verify", "--in", "backup", ...to, "--concurrency", "3"]).concurrency, 3)
  for (const args of [
    ["copy", ...from, ...to],
    ["import", "--in", "d", ...to, ...from],
    ["export", ...from, ...ids, "--out", "d", "--replace"],
    ["verify", ...from, ...to, ...ids, "--in", "d"],
    ["copy", ...from, ...to, ...ids, "--concurrency", "0"],
    ["copy", ...from, ...to, ...ids, "--json", "--json"],
  ])
    assert.throws(() => argumentsFor(args))
})
test("no URL credentials, secret-bearing query or token argument appears in diagnostics", () => {
  for (const args of [
    ["--from", "https://x:DO_NOT_PRINT@example.test"],
    ["--from", "https://example.test/?DO_NOT_PRINT"],
    ["--DO_NOT_PRINT", "not-supported"],
  ]) {
    assert.throws(
      () => argumentsFor(["copy", ...args, "--from-token-env", "FROM", ...to, ...ids]),
      (e) => !e.message.includes("DO_NOT_PRINT"),
    )
  }
})
