import assert from "node:assert/strict"
import { dirname } from "node:path"
import { test } from "node:test"
import { loadExtension } from "../../../../packages/cli/src/extension-source.ts"
import { preview } from "../preview.mjs"

test("the preview serves the reviewed client and cannot serve arbitrary files", async t => {
  const { origin, digest, close } = await preview()
  t.after(close)
  const built = await loadExtension(dirname(import.meta.dirname), "build")
  assert.equal(digest, built.digest)
  assert.equal(built.release.id, "disco-room")
  assert.deepEqual(Object.keys(built.release.media), ["microphone"])
  assert.deepEqual(built.release.permissions, [])
  assert.equal(built.release.backend, undefined)
  const home = await fetch(origin)
  assert.equal(home.status, 200)
  assert.match(home.headers.get("permissions-policy"), /microphone=\(\)/)
  assert.match(home.headers.get("content-security-policy"), /default-src 'none'/)
  assert.match(await home.text(), /src="\/preview.mjs"/)
  const script = await fetch(origin + "/preview.mjs")
  assert.equal(script.status, 200)
  assert.match(await script.text(), /from "\.\/release\.mjs"/)
  const served = await fetch(origin + "/release.mjs")
  assert.equal(served.status, 200)
  assert.ok((await served.text()) === built.release.client.code, "Preview client differs from the CLI build")
  assert.equal((await fetch(origin + "/openwork.json")).status, 404)
  assert.equal((await fetch(origin + "/release.mjs", { method: "POST" })).status, 404)
})
