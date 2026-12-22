import assert from "node:assert/strict"
import { once } from "node:events"
import { readFile, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { join } from "node:path"
import test from "node:test"
import { address, bucket, eventually, fleet, needs, response, rows, text, url, write } from "./fixture/harness.mjs"

const names = ["openwork-headless-runner", "openwork-artifact-storage", "openwork-cloud-chats"]
const opts = { skip: await needs("WORKERD_BIN", "RUSTFS_BIN"), timeout: 90_000 }

test("one catalog serves three isolated namespaces through failover and a fresh disk", opts, async t => {
  const f = await fleet(t)
  const relay = createServer((req, res) => res.end("relay"))
  relay.listen(8789, "127.0.0.1")
  await once(relay, "listening")
  t.after(() => relay.close())
  const path = join(f.bundle, "wrangler.json")
  const config = JSON.parse(await readFile(path))
  const js = join(f.bundle, "index.js")
  await writeFile(js, (await readFile(js, "utf8")).replace("18914", "8789"))
  for (const name of names) {
    await writeFile(path, JSON.stringify({ ...config, name, vars: { VERSION: name } }))
    await f.deploy(...(name === names[0] ? [] : ["--shared"]))
  }
  async function boot(base) {
    const peer = address(base + 3)
    const proc = f.startHost("node", "--service", names[0], "--bucket", bucket, "--listen", address(base),
      "--artifact-listen", address(base + 1), "--chat-listen", address(base + 2),
      "--cluster-addr", peer, "--data-dir", join(f.root, String(base)))
    await proc.checkReady(() => f.command("ready", "--cluster-addr", peer, "--url", url(base), "--timeout-ms", "10000"))
    for (const [i, name] of names.entries()) assert.equal(await text(base + i, "/version"), name)
    return proc
  }
  const first = await boot(18930)
  for (const port of [18930, 18931]) assert.ok(!(await response(port, "/outbound")).ok)
  assert.equal(await text(18932, "/outbound"), "relay")
  const saved = await Promise.all(names.map((name, i) => write(18930 + i, name)))
  const verify = async base => {
    for (const [i, row] of saved.entries()) assert.deepEqual(await rows(base + i), [row])
  }
  const next = await boot(18940)
  await verify(18940)
  assert.equal((await first.stop("SIGKILL")).signal, "SIGKILL")
  await eventually(() => verify(18940), 28_000)
  await next.stop()
  await boot(18950)
  await verify(18950)
})
