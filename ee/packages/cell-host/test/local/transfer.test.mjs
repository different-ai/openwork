import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import test from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { celld, workerd, exec, setup, skip, token } from "./transfer-fixture/hosts.mjs"

const auth = { authorization: "Bearer " + token }
const route = (host, id, action) => `${host}/cell-transfer/v1/cells/${id}/${action}`
async function checked(url, opts) {
  const r = await fetch(url, opts)
  if (!r.ok) assert.fail(`${new URL(url).pathname}: HTTP ${r.status} ${(await r.text()).slice(0, 450)}`)
  return r
}
const app = async (host, path, name) =>
  (await checked(`${host}/${path}${path.includes("?") ? "&" : "?"}name=${name}`)).json()
const manifest = async (host, id) => (await checked(route(host, id, "manifest"), { headers: auth })).json()
const dump = async (host, id) => (await checked(route(host, id, "export"), { headers: auth })).text()
const put = (host, id, body, replace = false) =>
  fetch(route(host, id, "import" + (replace ? "?replace=1" : "")), { method: "PUT", body, headers: auth })
async function error(res, status, code) {
  const r = await res,
    text = await r.text()
  assert.equal(r.status, status, text.slice(0, 300))
  assert.equal(JSON.parse(text).error, code)
}
async function cli(args, expected = 0) {
  let stdout, stderr, code
  try {
    ;({ stdout, stderr } = await exec(
      process.execPath,
      [fileURLToPath(new URL("../../bin/cell-transfer.mjs", import.meta.url)), ...args, "--json"],
      { env: { TRANSFER_FROM: token, TRANSFER_TO: token, PATH: process.env.PATH }, timeout: 120000 },
    ))
    code = 0
  } catch (e) {
    ;({ stdout, stderr, code } = e)
  }
  assert.ok(!(stdout + stderr).includes(token), "Token leaked in CLI output")
  assert.equal(code, expected, stdout + stderr)
  return JSON.parse(stdout)
}
const from = (h) => ["--from", h, "--from-token-env", "TRANSFER_FROM"]
const to = (h) => ["--to", h, "--to-token-env", "TRANSFER_TO"]
const sha = (s) => createHash("sha256").update(s).digest("hex")
function sealed(lines) {
  const content = lines.map((x) => JSON.stringify(x) + "\n").join("")
  return content + JSON.stringify({ type: "end", digest: sha(content) }) + "\n"
}

test("logical transfer on actual storage engines", { skip, timeout: 240000 }, async (t) => {
  const { dir, freshWorkerd } = await setup(t)
  await t.test("transfer a message larger than half the SQLite row limit", async () => {
    const name = "large-message"
    const id = await app(celld, "id", name)
    await app(celld, "large-message", name)
    const data = await dump(celld, id)
    const rows = data
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter((line) => line.type === "row")
    assert.deepEqual(
      rows.map((row) => row.values[1]),
      [
        ["i", "1"],
        ["i", "2"],
      ],
    )
    assert.equal(Buffer.from(rows[1].values[2][1], "base64").length, 1_200_000)
    assert.equal((await put(workerd, id, data)).status, 200)
    assert.equal(sha(await dump(workerd, id)), sha(data))
  })
  await t.test("copy and fail back: same id, SQL, KV, alarm and later write", async () => {
    for (const [source, dest, name] of [
      [celld, workerd, "outbound"],
      [workerd, celld, "inbound"],
    ]) {
      const id = await app(source, "id", name),
        ids = join(dir, name + ".txt")
      assert.equal(await app(dest, "id", name), id)
      await writeFile(ids, `Sample:${id}\n${id}\n`)
      const flags = [...from(source), ...to(dest), "--ids-file", ids]
      const at = Date.now() + 5000
      await app(source, "seed?alarm=" + at, name)
      const before = await app(source, "read", name),
        m = await manifest(source, id)
      assert.equal(m.alarm, at)
      assert.equal(m.kv.entries, 2)
      assert.equal(before.written, true)
      assert.equal(before.rows.find((r) => r.k === "integer").t, "integer")
      assert.equal(before.rows.find((r) => r.k === "real").t, "real")
      assert.equal(before.rows.find((r) => r.k === "text").t, "text")
      assert.equal(before.rows[0].big, "9223372036854775807")
      assert.equal(before.rows.find((r) => r.k === "nul").value, "610062")
      assert.equal(before.rows.find((r) => r.k === "invalid").value, "EDA080")
      const empty = await manifest(dest, id)
      const plan = await cli(["copy", ...flags, "--dry-run"])
      assert.equal(plan.rows, 15)
      assert.equal(plan.cells, 1)
      assert.ok(plan.bytes > 5000)
      assert.deepEqual(await manifest(dest, id), empty)
      assert.equal((await cli(["copy", ...flags])).failures, 0)
      assert.deepEqual(await manifest(dest, id), m)
      assert.deepEqual(await app(dest, "read", name), before)
      assert.equal(await app(dest, "imports", name), 1)
      assert.equal((await cli(["verify", ...flags])).failures, 0)
      await app(dest, "write", name)
      assert.equal((await app(dest, "read", name)).log.at(-1).msg, "after")
      assert.equal((await cli(["verify", ...flags], 1)).failures, 1)
      for (let i = 0; i < 120 && !(await app(dest, "fired", name)); i++) await delay(120)
      assert.equal(await app(dest, "fired", name), true, "imported alarm did not run")
      t.diagnostic(
        `${name} ${id} SHA-256 ${m.digest}, ${plan.bytes} bytes; plain sql.exec(max int) => ${await app(source, "rounding", name)}`,
      )
    }
  })
  for (const [label, host] of [
    ["workerd", workerd],
    ["celld", celld],
  ]) {
    await t.test(label + " HTTP refusals, clean replacement and SQL rollback", async () => {
      const name = "negative",
        id = await app(host, "id", name)
      const health = host + "/cell-transfer/v1/health"
      await error(fetch(health + "?disabled", { headers: auth }), 404, "not_found")
      await error(fetch(health), 401, "unauthorized")
      await error(fetch(health, { headers: { authorization: "Bearer invalid" } }), 401, "unauthorized")
      await error(
        fetch(host + "/forward?name=" + name, { headers: { "x-cell-transfer": "true", "x-internal-request": "1" } }),
        401,
        "unauthorized",
      )
      for (const bad of ["xyz", "1".repeat(64)])
        await error(fetch(route(host, bad, "manifest"), { headers: auth }), 400, "invalid_id")
      await app(host, "seed", name)
      const data = await dump(host, id),
        lines = data
          .trimEnd()
          .split("\n")
          .map((s) => JSON.parse(s)),
        orig = await manifest(host, id)
      await error(fetch(route(host, id, "export?small"), { headers: auth }), 413, "cell_too_large")
      await error(put(host, id, data), 409, "cell_not_empty")
      await error(put(host, id, "oops\n", true), 400, "invalid_archive")
      await error(put(host, id, data.slice(0, data.lastIndexOf('{"type":"end"')), true), 400, "invalid_archive")
      await error(put(host, id, data.replace(orig.digest, "a".repeat(64)), true), 422, "digest_mismatch")
      await error(put(host, await app(host, "id", "other"), data, true), 400, "id_mismatch")
      assert.deepEqual(await manifest(host, id), orig)
      await app(host, "wipe", name)
      const afterWipe = (await dump(host, id))
        .trim()
        .split("\n")
        .map((s) => JSON.parse(s))
        .filter((s) => s.type === "schema")
        .map((s) => s.name)
      t.diagnostic(`${label} catalog after bare deleteAll: ${JSON.stringify(afterWipe)}`)
      await app(host, "stale", name)
      await error(put(host, id, data), 409, "cell_not_empty")
      assert.equal((await put(host, id, data, true)).status, 200)
      assert.deepEqual(await manifest(host, id), orig)
      const duplicate = lines.find((r) => r.type === "row" && r.table === "sample")
      const bad = sealed(lines.slice(0, -1).flatMap((r) => (r === duplicate ? [r, r] : [r])))
      assert.ok(!(await put(host, id, bad, true)).ok)
      const clean = await manifest(host, id)
      assert.deepEqual(clean.tables, [])
      assert.equal(clean.kv.entries, 0)
      assert.equal(clean.alarm, null)
      await app(host, "fresh", name)
      assert.equal((await put(host, id, data)).status, 200)
      assert.deepEqual(await manifest(host, id), orig)
      for (const [cmd, status, code] of [
        ["auto", 422, "unsupported_schema"],
        ["generated", 422, "unsupported_schema"],
        ["invalid-kv", 422, "unsupported_kv"],
      ]) {
        await app(host, cmd, cmd)
        const res = await fetch(route(host, await app(host, "id", cmd), "export"), { headers: auth })
        await error(res, status, code)
      }
    })
    await t.test(label + " simultaneous writer cannot tear a snapshot", async () => {
      const name = "busy",
        id = await app(host, "id", name)
      await app(host, "prepare-pair", name)
      const write = async () => {
        for (let i = 0; i < 24; i++) await app(host, "bump", name)
      }
      const read = async () => {
        const states = []
        for (let i = 0; i < 24; i++) {
          const text = await dump(host, id),
            records = text
              .trim()
              .split("\n")
              .map((s) => JSON.parse(s)),
            rows = records.filter((r) => r.type === "row")
          assert.deepEqual(
            rows.map((r) => r.table),
            ["a", "b"],
          )
          assert.deepEqual(rows[0].values, rows[1].values)
          assert.equal(records.at(-1).digest, sha(text.slice(0, text.lastIndexOf('{"type":"end"'))))
          states.push(Number(rows[0].values[0][1]))
        }
        assert.ok(states.every((n) => n >= 0 && n <= 48))
        assert.ok(new Set(states).size > 1)
      }
      await Promise.all([write(), write(), read()])
    })
  }
  await t.test("archive restore from empty disk, verified gzip and digest", async () => {
    const name = "backup",
      id = await app(workerd, "id", name),
      ids = join(dir, "backup.ids"),
      out = join(dir, "archive")
    await app(workerd, "seed", name)
    const before = await app(workerd, "read", name)
    await writeFile(ids, id + "\n")
    await cli(["export", ...from(workerd), "--ids-file", ids, "--out", out])
    const verify = ["verify", "--in", out, ...to(workerd)],
      restore = ["import", "--in", out, ...to(workerd)]
    await freshWorkerd()
    assert.deepEqual((await manifest(workerd, id)).tables, [])
    await cli([...restore, "--dry-run"])
    assert.deepEqual((await manifest(workerd, id)).tables, [])
    await cli(restore)
    await app(workerd, "write", name)
    assert.equal((await cli(restore, 1)).failures, 1)
    await cli([...restore, "--replace"])
    await cli(verify)
    assert.deepEqual(await app(workerd, "read", name), before)
    const file = join(out, id + ".ndjson.gz"),
      gzip = await readFile(file)
    gzip[Math.floor(gzip.length / 2)] ^= 1
    await writeFile(file, gzip)
    assert.equal((await cli([...restore, "--replace"], 1)).failures, 1)
    assert.equal((await cli(verify, 1)).failures, 1)
    assert.deepEqual(await app(workerd, "read", name), before)
  })
  await t.test("50000 rows and 20 MB payload on disk", async () => {
    const id = await app(celld, "id", "bulk")
    await app(celld, "bulk", "bulk")
    const begin = performance.now(),
      body = await dump(celld, id),
      mid = performance.now()
    const r = await put(workerd, id, body),
      result = await r.json()
    assert.equal(r.status, 200, JSON.stringify(result))
    assert.equal(result.tables[0].rows, 50000)
    const finish = performance.now()
    assert.equal(result.digest, (await manifest(celld, id)).digest)
    const reverseStart = performance.now(),
      back = await dump(workerd, id),
      reverseMid = performance.now()
    const restored = await put(celld, id, back, true),
      final = await restored.json(),
      reverseEnd = performance.now()
    assert.equal(restored.status, 200, JSON.stringify(final))
    assert.deepEqual(final, result)
    t.diagnostic(
      `50000 x 400 payload bytes: ${Buffer.byteLength(body)} NDJSON bytes; celld export ${Math.round(mid - begin)} ms; workerd import + destination digest ${Math.round(finish - mid)} ms; workerd export ${Math.round(reverseMid - reverseStart)} ms; celld replace + destination digest ${Math.round(reverseEnd - reverseMid)} ms`,
    )
  })
})
