import assert from "node:assert/strict"
import test from "node:test"
import { cellId, celldNamespaceKey } from "../src/identity.mjs"

test("known celld and Wrangler namespaces produce their respective IDs", () => {
  const name = "org_00000000000000000000000000/cob_00000000000000000000000000"
  const key = celldNamespaceKey("openwork-artifact-storage", "ArtifactDatabase")
  assert.equal(key, "cells:v1:25:openwork-artifact-storage:ArtifactDatabase")
  assert.equal(cellId(key, name), "a974f6efcbe94bc866b616fb07b98345bd0d3e1676a71c40becbf09063a0f85c")
  assert.equal(cellId("openwork-artifact-storage-ArtifactDatabase", name), "a4beaab5e8acd1d95034e9be56051677864bd6d4131cf573589757b1da525d2b")
  assert.equal(celldNamespaceKey("孵é", "Cell"), "cells:v1:5:孵é:Cell")
})
