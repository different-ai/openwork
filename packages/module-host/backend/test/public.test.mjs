import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import ts from "typescript"
import * as backend from "@openwork/module-host/backend"

test("the public subpath builds in a strict TS project and rejects unsafe call sites", () => {
  assert.equal(backend.protocol, "openwork.backend.v1")
  for (const name of [
    "describeBackend", "reviewDescriptor", "reviewInstallation", "installBackend", "generateClient",
    "createProvider", "typescriptBackend", "workerdBackend", "remoteBackend", "descriptorFromTypeScript",
  ]) assert.equal(typeof backend[name], "function")
  const file = fileURLToPath(new URL("public-types.mts", import.meta.url))
  const fixture = readFileSync(file, "utf8").trimEnd().split("\n")
  const invalid = [
    ["policy.enabled = async () => true", 2322],
    ['policy.backends.local = "secret"', 2322],
    ['await active.invoke({ name: "getMeeting", input: { id: "m1" } })', 2345],
    ['call.actor.memberId = "next"', 2540],
    ['plan.policy.resources["storage.admin"] = "all"', 2551],
  ]
  const options = {
    strict: true, noEmit: true, noUncheckedIndexedAccess: true, types: ["node"],
    typeRoots: [fileURLToPath(new URL("../../node_modules/@types/", import.meta.url))],
    module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2023,
  }
  const host = ts.createCompilerHost(options)
  const read = host.readFile
  host.readFile = name => name === file ? [...fixture, ...invalid.map(([source]) => source)].join("\n") : read(name)
  const program = ts.createProgram([file], options, host)
  const diagnostics = ts.getPreEmitDiagnostics(program)
  const actual = diagnostics.map(d => [
    d.file?.fileName, d.file?.getLineAndCharacterOfPosition(d.start).line, d.code,
  ])
  const expected = invalid.map(([, code], index) => [file, fixture.length + index, code])
  assert.deepEqual(actual, expected, ts.formatDiagnostics(diagnostics, host))
})
