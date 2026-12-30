import { DatabaseSync } from "node:sqlite"
import { createServer } from "node:http"
import { once } from "node:events"
import { issueSecret, readJson, check, digest, json, id, z } from "../../../../packages/module-host/index.mjs"

const command = z.strictObject({ on: z.boolean(), operation: id, expected: z.int().nonnegative() })
const state = z.strictObject({ id, on: z.boolean(), revision: z.int().nonnegative(), operation: id })

// A test double for a home controller. The same API can run on a customer's server.
export async function deviceBridge(ids, filename = ":memory:") {
  const token = issueSecret()
  const db = new DatabaseSync(filename)
  db.exec("CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, active INTEGER, revision INTEGER, last TEXT); CREATE TABLE IF NOT EXISTS received (id TEXT PRIMARY KEY, command TEXT)")
  for (const id of ids) db.prepare("INSERT OR IGNORE INTO devices VALUES (?,0,0,'initial')").run(id)
  let lost = false, reads = 0
  const server = createServer(async (req, res) => {
    const key = /^\/device\/([a-z-]+)$/.exec(req.url)?.[1]
    if (!ids.includes(key) || req.headers.authorization !== "Bearer " + token || !["GET", "PUT"].includes(req.method)) {
      res.writeHead(403).end()
      return
    }
    if (req.method === "PUT") {
      let request
      try { request = command.parse(await readJson(req, 2048)) } catch { res.writeHead(400).end(); return }
      const hash = digest(json([key, request.on]))
      db.exec("BEGIN IMMEDIATE")
      try {
        const match = db.prepare("SELECT command FROM received WHERE id=?").get(request.operation)
        check(!match || match.command === hash, "changed")
        if (!match) {
          const updated = db.prepare("UPDATE devices SET active=?, revision=revision+1, last=? WHERE id=? AND revision=?")
            .run(Number(request.on), request.operation, key, request.expected).changes
          check(updated === 1, "stale")
          db.prepare("INSERT INTO received VALUES(?,?)").run(request.operation, hash)
        }
        db.exec("COMMIT")
      } catch {
        db.exec("ROLLBACK")
        res.writeHead(409).end()
        return
      }
      if (lost) { lost = false; req.socket.destroy(); return }
    } else reads++
    const result = db.prepare("SELECT * FROM devices WHERE id=?").get(key)
    res.writeHead(200, { "Content-Type": "application/json" })
    res.end(JSON.stringify({ id: result.id, on: Boolean(result.active), revision: result.revision, operation: result.last }))
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  return {
    origin: "http://127.0.0.1:" + server.address().port, token,
    get reads() { return reads },
    loseReply() { lost = true },
    async close() { await new Promise(resolve => { server.close(resolve); server.closeAllConnections() }); db.close() },
  }
}

export function bindDevice(host, org, bridge) {
  return host.bind(org, "home", "device", connectDevice(bridge), { readOnly: input => !Object.hasOwn(input, "change") })
}

export function connectDevice({ origin, token }) {
  const url = new URL(origin)
  check(origin === url.origin && (url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1")), "private_origin")
  return async ({ device, change }, { signal } = {}) => {
    const endpoint = origin + "/device/" + encodeURIComponent(device)
    const send = body => fetch(endpoint, { method: body ? "PUT" : "GET", redirect: "error", cache: "no-store",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(3000)]) : AbortSignal.timeout(3000),
      body: body && JSON.stringify(command.parse(body)) })
    if (change) {
      const sent = await send(change).catch(() => null)
      await sent?.body?.cancel()
      check(!sent || sent.ok, "device_changed", "The device changed. Refresh its current state.", 409)
    }
    const response = await send()
    check(response.ok, "offline", "The controller is offline. The switch state is unknown.", 503)
    const actual = state.parse(await response.json())
    check(actual.id === device && (!change || change.operation === actual.operation && change.on === actual.on),
      "unconfirmed", "The controller could not confirm the change. Refresh the room.", 409)
    return actual
  }
}
