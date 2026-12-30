import { DatabaseSync } from "node:sqlite"
import { randomUUID } from "node:crypto"
import { check, json, parse, id } from "./protocol.mjs"

export function openStorage(filename) {
  const db = new DatabaseSync(filename)
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS config (kind TEXT, org TEXT, id TEXT, revision INTEGER, data TEXT, PRIMARY KEY(kind,org,id));
    CREATE TABLE IF NOT EXISTS credentials (
      token TEXT PRIMARY KEY, org TEXT, actor TEXT, app TEXT, memberVersion INTEGER, appVersion INTEGER,
      scopes TEXT, expires INTEGER, exact TEXT
    );
    CREATE TABLE IF NOT EXISTS resources (
      org TEXT, package TEXT, collection TEXT, key TEXT, revision INTEGER, data TEXT, PRIMARY KEY(org,package,collection,key)
    );
    CREATE TABLE IF NOT EXISTS history (
      cursor INTEGER PRIMARY KEY AUTOINCREMENT, org TEXT, package TEXT, collection TEXT, key TEXT,
      revision INTEGER, actor TEXT, app TEXT, occurred INTEGER, detail TEXT
    );
    CREATE INDEX IF NOT EXISTS replay ON history(org,package,collection,key,cursor);
    CREATE TABLE IF NOT EXISTS intents (
      org TEXT, actor TEXT, app TEXT, operation TEXT, request TEXT, input TEXT,
      PRIMARY KEY(org,actor,app,operation,request)
    );
    CREATE TABLE IF NOT EXISTS provider_leases (
      invocation TEXT PRIMARY KEY, lease TEXT NOT NULL, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS provider_dispatches (
      invocation TEXT NOT NULL, step INTEGER NOT NULL, binding TEXT NOT NULL, generation TEXT NOT NULL,
      payload TEXT NOT NULL, started INTEGER NOT NULL, deduplication TEXT, retryUntil INTEGER, confirmed INTEGER,
      PRIMARY KEY(invocation,step)
    );
    CREATE TABLE IF NOT EXISTS results (
      org TEXT, actor TEXT, app TEXT, operation TEXT, request TEXT, input TEXT, output TEXT,
      PRIMARY KEY(org,actor,app,operation,request)
    );
    CREATE TABLE IF NOT EXISTS audit (
      event TEXT PRIMARY KEY, org TEXT, actor TEXT, member TEXT, app TEXT, operation TEXT, request TEXT,
      status TEXT, occurred INTEGER, delivered INTEGER DEFAULT 0,
      UNIQUE(org,actor,app,operation,request,status)
    );
    CREATE INDEX IF NOT EXISTS pending ON audit(delivered,occurred);
  `)
  function transact(fn) {
    db.exec("BEGIN IMMEDIATE")
    try {
      const value = fn()
      check(!(value instanceof Promise), "async_transaction", "Transactions must complete before making a network call.", 500)
      db.exec("COMMIT")
      return value
    } catch (error) {
      db.exec("ROLLBACK")
      throw error
    }
  }
  function read(kind, org, key) {
    const record = db.prepare("SELECT revision,data FROM config WHERE kind=? AND org=? AND id=?").get(kind, org, key)
    return record ? { revision: record.revision, ...JSON.parse(record.data) } : undefined
  }
  function configure(kind, org, key, data) {
    return db.prepare(`INSERT INTO config VALUES (?,?,?,1,?) ON CONFLICT(kind,org,id)
      DO UPDATE SET revision=revision+1, data=excluded.data RETURNING revision`).get(kind, org, key, json(data)).revision
  }
  function audit(principal, operation, request, status, now) {
    db.prepare("INSERT OR IGNORE INTO audit VALUES(?,?,?,?,?,?,?,?,?,0)")
      .run(randomUUID(), principal.org, principal.actor, principal.member, principal.app, operation, request, status, now)
  }
  async function drainAudit(deliver, limit = 64) {
    const rows = db.prepare(`SELECT event,org,actor,member,app,operation,request,status,occurred FROM audit
      WHERE delivered=0 ORDER BY rowid LIMIT ?`).all(limit)
    for (const row of rows) {
      const result = await deliver({ ...row })
      check(result === row.event, "no_ack", "Audit destination did not acknowledge the event.", 503)
      db.prepare("UPDATE audit SET delivered=1 WHERE event=?").run(row.event)
    }
    return rows.length
  }
  return { db, transact, audit, drainAudit, read, configure, close: () => db.close() }
}

function unpack(row) {
  return row && { key: row.key, revision: row.revision, value: JSON.parse(row.data) }
}

export function resources(db, owner, principal, writable, now, isLive) {
  const prefix = [principal.org, owner]
  const checkLive = () => check(isLive(), "closed", "This operation has ended.", 409)
  const get = (collection, key) => {
    checkLive()
    return unpack(db.prepare("SELECT key,revision,data FROM resources WHERE org=? AND package=? AND collection=? AND key=?")
      .get(...prefix, parse(id, collection), parse(id, key)))
  }
  const list = (collection, after = "", limit = 200) => {
    checkLive()
    check(Number.isSafeInteger(limit) && limit > 0 && limit <= 1000, "invalid_limit")
    return db.prepare(`SELECT key,revision,data FROM resources WHERE org=? AND package=? AND collection=?
      AND key>? ORDER BY key LIMIT ?`).all(...prefix, parse(id, collection), after, limit).map(unpack)
  }
  const put = (collection, key, expected, value, detail = null) => {
    checkLive()
    check(writable, "read_only")
    const current = get(collection, key)
    check((current?.revision ?? 0) === expected, "conflict", "This item changed. Review the latest version.", 409)
    const data = json(value)
    check(data !== undefined && Buffer.byteLength(data) <= 2_097_152, "size", "The item is too large.", 413)
    const revision = expected + 1
    db.prepare(`INSERT INTO resources VALUES (?,?,?,?,?,?) ON CONFLICT(org,package,collection,key)
      DO UPDATE SET revision=excluded.revision,data=excluded.data`).run(...prefix, collection, key, revision, data)
    db.prepare("INSERT INTO history(org,package,collection,key,revision,actor,app,occurred,detail) VALUES(?,?,?,?,?,?,?,?,?)")
      .run(...prefix, collection, key, revision, principal.actor, principal.app, now, json(detail))
    return { key, revision, value }
  }
  const history = (collection, key, cursor = 0) => {
    checkLive()
    check(Number.isSafeInteger(cursor) && cursor >= 0, "cursor")
    return db.prepare(`SELECT cursor,revision,actor,app,occurred,detail FROM history
      WHERE org=? AND package=? AND collection=? AND key=? AND cursor>? ORDER BY cursor LIMIT 100`)
      .all(...prefix, parse(id, collection), parse(id, key), cursor).map(row => ({ ...row, detail: JSON.parse(row.detail) }))
  }
  return Object.freeze({ get, list, put, history })
}
