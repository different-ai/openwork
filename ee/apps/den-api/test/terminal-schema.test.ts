import assert from "node:assert/strict"
import test from "node:test"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { terminalClientSchema, terminalHostSchema } from "../src/computers/terminal-schema.js"

const code = "0123456789abcdef".repeat(2)
const host = { code, ack: 0 }
const client = { code, computerId: createDenTypeId("remoteDevice"), after: 0 }

test("both exchanges require exactly 32 lowercase hexadecimal characters", () => {
  for (const malformed of [undefined, "", code.slice(1), `${code}f`, code.toUpperCase(), `${code.slice(1)}g`, `${code}\n`]) {
    assert.equal(terminalHostSchema.safeParse({ ...host, code: malformed }).success, false)
    assert.equal(terminalClientSchema.safeParse({ ...client, code: malformed }).success, false)
  }
})

test("host accepts a poll, stop, or one output chunk of up to 16,384 UTF-16 code units", () => {
  const output = { seq: 1, data: "🙂".repeat(8_192) }
  assert.deepEqual(terminalHostSchema.parse(host), host)
  assert.deepEqual(terminalHostSchema.parse({ ...host, stop: true }), { ...host, stop: true })
  assert.deepEqual(terminalHostSchema.parse({ ...host, ack: 1, output }), { ...host, ack: 1, output })
  assert.equal(terminalHostSchema.safeParse({ ...host, output: { ...output, data: `${output.data}x` } }).success, false)
})

test("host rejects malformed sequences, non-boolean stop, and unrecognized fields", () => {
  for (const ack of [undefined, -1, 0.5, "1", Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(terminalHostSchema.safeParse({ ...host, ack }).success, false)
  }
  for (const seq of [undefined, -1, 0, 1.5, "1", Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(terminalHostSchema.safeParse({ ...host, output: { seq, data: "output" } }).success, false)
  }
  for (const [label, fields] of Object.entries({
    "output array": { output: [{ seq: 1, data: "output" }] },
    "missing output data": { output: { seq: 1 } },
    "unknown output field": { output: { seq: 1, data: "output", extra: true } },
    "non-boolean stop": { stop: "true" },
    "unknown host field": { action: "open" },
  })) {
    assert.equal(terminalHostSchema.safeParse({ ...host, ...fields }).success, false, label)
  }
})

test("client accepts a read poll and each terminal action and preserves terminal input", () => {
  const exactInput = "\u001b[A\u0003\r\n "
  for (const body of [
    client,
    { ...client, action: "open" },
    { ...client, action: "open", cols: 20, rows: 5 },
    { ...client, action: "input", data: exactInput },
    { ...client, action: "input", data: "🙂".repeat(2_048) },
    { ...client, action: "resize", cols: 500, rows: 200 },
    { ...client, action: "close" },
    { ...client, action: "detach", after: Number.MAX_SAFE_INTEGER },
  ]) {
    assert.deepEqual(terminalClientSchema.parse(body), body)
  }
})

test("client requires a remote device TypeID and a safe nonnegative cursor", () => {
  for (const computerId of [undefined, "", createDenTypeId("member")]) {
    assert.equal(terminalClientSchema.safeParse({ ...client, computerId }).success, false)
  }
  for (const after of [undefined, -1, 0.5, "1", Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(terminalClientSchema.safeParse({ ...client, after }).success, false)
  }
})

test("client rejects unexpected actions and missing, invalid, or unrelated payload fields", () => {
  for (const [label, fields] of Object.entries({
    "unknown action": { action: "stop" },
    "null action": { action: null },
    "data on a poll": { data: "input" },
    "data on open": { action: "open", data: "input" },
    "size on detach": { action: "detach", cols: 80, rows: 24 },
    "unknown client field": { action: "close", extra: true },
    "missing input data": { action: "input" },
    "non-string input": { action: "input", data: 5 },
    "oversized input": { action: "input", data: `${"🙂".repeat(2_048)}x` },
    "missing resize rows": { action: "resize", cols: 80 },
    "columns too small": { action: "resize", cols: 19, rows: 24 },
    "columns too large": { action: "open", cols: 501, rows: 24 },
    "rows too small": { action: "open", cols: 80, rows: 4 },
    "rows too large": { action: "resize", cols: 80, rows: 201 },
    "fractional dimensions": { action: "resize", cols: 80.5, rows: 24 },
    "string dimensions": { action: "resize", cols: 80, rows: "24" },
  })) {
    assert.equal(terminalClientSchema.safeParse({ ...client, ...fields }).success, false, label)
  }
})
