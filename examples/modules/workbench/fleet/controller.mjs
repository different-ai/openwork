import { DatabaseSync } from "node:sqlite"
import { createServer } from "node:http"
import { once } from "node:events"
import { check, Fault, digest, fingerprint, issueSecret, parse, readJson } from "../../../../packages/module-host/index.mjs"
import { capabilities, request, version } from "./contract.mjs"

export function sixMacs(busy = 0) {
  return Array.from({ length: 6 }, (_, i) => ({
    device: "mac-" + (i + 1), kind: "mac", tool: "Xcode", version: i < 3 ? "17.1" : "17.2", occupied: i < busy,
  }))
}

export function createController({ provider, filename, devices, previews, clock = Date.now, reset = () => true, centsPerMinute = 12 }) {
  const db = new DatabaseSync(filename)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, profile TEXT, state TEXT, resets INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS leases (operation TEXT PRIMARY KEY, org TEXT, actor TEXT, digest TEXT, body TEXT, state TEXT,
      device TEXT, start INTEGER, expires INTEGER, boot INTEGER, reset TEXT, cents INTEGER, rate INTEGER);
    CREATE TABLE IF NOT EXISTS tickets (digest TEXT PRIMARY KEY, operation TEXT, expires INTEGER, boot INTEGER);
    CREATE TABLE IF NOT EXISTS commands (operation TEXT, command TEXT, method TEXT, PRIMARY KEY(operation,command));
    CREATE TABLE IF NOT EXISTS settlements (operation TEXT PRIMARY KEY, cents INTEGER, seconds INTEGER);
  `)
  if (previews) db.exec(`
    BEGIN IMMEDIATE;
    DELETE FROM tickets;
    UPDATE leases SET boot=boot+1 WHERE state IN ('active','paused');
    COMMIT;
  `)
  const profiles = new Map()
  for (const { device, occupied, ...profile } of devices) {
    const hash = fingerprint(profile)
    profiles.set(hash, profile)
    db.prepare("INSERT OR IGNORE INTO devices(id,profile,state) VALUES (?,?,?)").run(device, hash, occupied ? "external" : "free")
  }
  const inventory = parse(capabilities, { contract: version, provider, profiles: [...profiles.values()],
    ...(previews ? { previews: previews.revisions } : {}), maxSeconds: 3600, centsPerMinute, resetBeforeReuse: true, lookupByOperation: true, resumable: true })
  const lookup = operation => db.prepare("SELECT * FROM leases WHERE operation=?").get(operation)
  function summary(row) {
    const { operation, org, actor, state, device, expires, boot, reset, cents } = row
    const commands = db.prepare("SELECT COUNT(*) AS total FROM commands WHERE operation=?").get(operation)
    const sequence = commands.total + boot + (reset ? 1 : 0)
    return { operation, org, actor, state, sequence, ...(device ? { device, expires, boot } : {}), ...(reset ? { reset, cents } : {}) }
  }
  function retire(row, status, now) {
    if (!["active", "paused"].includes(row.state)) return
    const seconds = Math.max(0, Math.ceil((Math.min(now, row.expires) - row.start) / 1000))
    const cents = Math.ceil(seconds / 60) * row.rate
    let clean = false
    previews?.discard(row.operation)
    try { clean = reset(row.device, row.operation) === true } catch {}
    db.prepare("DELETE FROM tickets WHERE operation=?").run(row.operation)
    db.prepare("UPDATE devices SET state=?, resets=resets+1 WHERE id=?").run(clean ? "free" : "quarantined", row.device)
    db.prepare("UPDATE leases SET state=?, reset=?, cents=? WHERE operation=?")
      .run(status, clean ? "clean" : "quarantined", cents, row.operation)
    db.prepare("INSERT INTO settlements VALUES(?,?,?)").run(row.operation, cents, seconds)
  }
  function transaction(fn) {
    db.exec("BEGIN IMMEDIATE")
    try {
      const now = clock()
      for (const row of db.prepare("SELECT * FROM leases WHERE state IN ('active','paused') AND expires<=?").all(now)) {
        retire(row, "expired", now)
      }
      const result = fn(now)
      db.exec("COMMIT")
      return result
    } catch (error) { db.exec("ROLLBACK"); throw error }
  }
  function execute({ method, body }, command) {
    return transaction(now => {
      if (method === "describe") return inventory
      const { operation, org, actor } = body
      const current = lookup(operation)
      if (current) check(current.org === org && current.actor === actor, "not_owner")
      if (method === "allocate") {
        if (current) {
          check(current.digest === fingerprint(body), "changed_allocation", "Allocation inputs changed.", 409)
          return summary(current)
        }
        const hash = fingerprint(body.profile)
        check(profiles.has(hash) && body.seconds <= inventory.maxSeconds, "unsupported")
        check(Math.ceil(body.seconds / 60) * inventory.centsPerMinute <= body.ceiling, "budget")
        const slot = db.prepare("SELECT id FROM devices WHERE profile=? AND state='free' ORDER BY id LIMIT 1").get(hash)
        if (slot) previews?.ensure(operation, 1, body)
        if (slot) db.prepare("UPDATE devices SET state='assigned' WHERE id=?").run(slot.id)
        db.prepare("INSERT INTO leases VALUES(?,?,?,?,?,?,?,?,?,?,NULL,NULL,?)").run(
          operation, org, actor, fingerprint(body), JSON.stringify(body), slot ? "active" : "capacity",
          slot?.id ?? null, now, now + body.seconds * 1000, 1, inventory.centsPerMinute)
        return summary(lookup(operation))
      }
      if (!current) return { operation, org, actor, state: "missing" }
      if (method === "status") return summary(current)
      if (method === "release" || method === "cancel") {
        retire(current, "released", now)
        return summary(lookup(operation))
      }
      check(["active", "paused"].includes(current.state), "inactive", "This lease has ended.", 409)
      if (method === "connect") {
        check(current.state === "active", "paused")
        const credential = issueSecret()
        const expires = Math.min(current.expires, now + 15_000)
        db.prepare("INSERT INTO tickets VALUES(?,?,?,?)").run(digest(credential), operation, expires, current.boot)
        return { operation, credential, expires }
      }
      const prior = db.prepare("SELECT method FROM commands WHERE operation=? AND command=?").get(operation, command)
      if (prior) {
        check(prior.method === method, "command_conflict")
        return summary(current)
      }
      if (method === "pause") {
        db.prepare("UPDATE leases SET state='paused' WHERE operation=?").run(operation)
        db.prepare("DELETE FROM tickets WHERE operation=?").run(operation)
      } else if (method === "resume") db.prepare("UPDATE leases SET state='active' WHERE operation=?").run(operation)
      else if (method === "restart") {
        previews?.ensure(operation, current.boot + 1, JSON.parse(current.body))
        db.prepare("UPDATE leases SET state='active', boot=boot+1 WHERE operation=?").run(operation)
        db.prepare("DELETE FROM tickets WHERE operation=?").run(operation)
      }
      db.prepare("INSERT INTO commands VALUES(?,?,?)").run(operation, command, method)
      return summary(lookup(operation))
    })
  }
  const redeem = credential => transaction(now => {
    const grant = db.prepare("DELETE FROM tickets WHERE digest=? RETURNING *").get(digest(credential))
    check(grant && grant.expires > now, "ticket_invalid")
    const lease = lookup(grant.operation)
    check(lease.state === "active" && lease.boot === grant.boot, "inactive")
    const { project, revision, profile } = JSON.parse(lease.body)
    return { project, revision, profile, boot: lease.boot, device: lease.device, expires: lease.expires, operation: lease.operation }
  })
  return {
    execute, async redeem(secret) {
      const session = redeem(secret)
      if (!previews) return session
      const preview = await previews.visit(session.operation, session.boot, session)
      return transaction(() => {
        const live = lookup(session.operation)
        check(live?.state === "active" && live.boot === session.boot, "inactive")
        return { ...session, preview }
      })
    },
    sweep: () => transaction(() => {}),
    inspect: () => transaction(() => ({
      devices: db.prepare("SELECT id,state,resets FROM devices ORDER BY id").all(),
      leases: db.prepare("SELECT * FROM leases").all().map(summary),
      settlements: db.prepare("SELECT * FROM settlements").all(),
    })),
    close: () => { previews?.close(); db.close() },
  }
}

export async function serveController(controller, { credential = issueSecret(), loseReply = () => false } = {}) {
  const server = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json")
    res.setHeader("cache-control", "no-store")
    try {
      check(req.method === "POST" && req.headers.host === new URL(origin).host, "route")
      if (req.url === "/session") {
        const secret = req.headers.authorization?.match(/^Bearer ([a-zA-Z0-9_-]{43})$/)?.[1]
        check(secret, "ticket_required")
        res.end(JSON.stringify(await controller.redeem(secret)))
        return
      }
      check(req.url === "/dispatch" && req.headers.authorization === "Bearer " + credential, "credential")
      const command = req.headers["idempotency-key"]
      check(typeof command === "string" && command.length <= 192, "missing_id")
      const input = parse(request, await readJson(req, 16_384))
      const result = controller.execute(input, command)
      if (loseReply(input, result)) return req.socket.destroy()
      res.end(JSON.stringify(result))
    } catch (error) {
      res.statusCode = error instanceof Fault ? error.status : 500
      res.end(JSON.stringify({ code: error instanceof Fault ? error.code : "failed" }))
    }
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const origin = "http://127.0.0.1:" + server.address().port
  const sweep = setInterval(() => controller.sweep(), 5000).unref()
  return { origin, credential, close: () => new Promise(resolve => {
    clearInterval(sweep)
    server.close(resolve)
    server.closeAllConnections()
  }) }
}
