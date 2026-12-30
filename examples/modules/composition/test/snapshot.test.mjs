import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { saveSnapshot } from "../snapshot.mjs"

test("save a complete large UI snapshot through the real CLI and publish no partial file for ambiguous windows", async t => {
  const folder = await mkdtemp(join(tmpdir(), "openwork-inspect-"))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const token = randomUUID()
  const tree = {
    id: "app",
    children: Array.from({ length: 1_700 }, (_, index) => ({
      id: "settings.path" + index, props: { label: "native", visible: "native" },
      owners: { label: "openwork", visible: "openwork" },
      observations: Array.from({ length: 6 }, (_, n) => ({ id: String(n), active: true, documentOrder: n })),
    })),
  }
  const result = { tree, revision: randomUUID(), state: { app: { name: "Test" } } }
  let ambiguous = false
  await using server = createServer(async (req, res) => {
    assert.equal(req.url, "/experimental/ui-control/request")
    assert.equal(req.headers.authorization, "Bearer " + token)
    let body = ""
    for await (const chunk of req) body += chunk
    assert.equal(JSON.parse(body).input.id, "modules.ui.inspect")
    if (ambiguous) return res.writeHead(409).end(JSON.stringify({ code: "ui_surface_ambiguous" }))
    res.end(JSON.stringify({ id: "modules.ui.inspect", ok: true, result }))
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const connection = { openworkUrl: "http://127.0.0.1:" + server.address().port, token }
  const { file, name } = await saveSnapshot(folder, connection)
  assert.equal(name, "Test")
  const info = await stat(file)
  assert.ok(info.size > 1024 * 1024)
  if (process.platform !== "win32") assert.equal(info.mode & 0o077, 0)
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), result)
  ambiguous = true
  await assert.rejects(saveSnapshot(folder, connection))
  assert.equal((await readdir(folder)).length, 1)
})
