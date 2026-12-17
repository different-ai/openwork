import { cellTransfer } from "@openwork-ee/cell-host/transfer"

export default {
  async fetch(request, env) {
    const url = new URL(request.url),
      namespace = env.CELLS
    const token = url.searchParams.has("disabled") ? "short" : env.CELL_TRANSFER_TOKEN
    const transfer = cellTransfer.route(request, { token, namespace })
    if (transfer) return transfer
    const name = url.searchParams.get("name") ?? "sample"
    const id = namespace.idFromName(name)
    if (url.pathname === "/id") return Response.json(id.toString())
    if (url.pathname === "/forward") {
      url.pathname = "/cell-transfer/v1/cells/" + id + "/export"
      return namespace.get(id).fetch(new Request(url, request))
    }
    return namespace.get(id).fetch(request)
  },
}

export class Sample {
  constructor(ctx, env) {
    this.ctx = ctx
    this.env = env
    this.imports = 0
  }
  alarm() {
    this.ctx.storage.kv.put("alarm-fired", true)
  }
  async fetch(request) {
    const url = new URL(request.url),
      ctx = this.ctx,
      s = ctx.storage,
      sql = s.sql
    if (cellTransfer.isCellRequest(request))
      return cellTransfer.handle(request, ctx, {
        token: this.env.CELL_TRANSFER_TOKEN,
        maxBytes: url.searchParams.has("small") ? 256 : undefined,
        afterImport: () => this.imports++,
        untouched: () => [...sql.exec("SELECT name FROM sqlite_schema WHERE name='fresh'")].length === 1,
      })
    switch (url.pathname) {
      case "/large-message":
        sql.exec(
          "CREATE TABLE messages(session_id TEXT NOT NULL, seq INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(session_id,seq))",
        )
        sql.exec("INSERT INTO messages VALUES('s',2,?),('s',1,'first')", "x".repeat(1_200_000))
        break
      case "/seed":
        s.transactionSync(() => {
          sql.exec("CREATE TABLE sample(k TEXT PRIMARY KEY, v, big INTEGER, payload BLOB) WITHOUT ROWID")
          sql.exec("CREATE INDEX sample_value ON sample(v)")
          sql.exec("CREATE TABLE log(msg TEXT REFERENCES sample(k))")
          sql.exec("CREATE VIEW recent AS SELECT msg FROM log")
          sql.exec("CREATE TRIGGER sample_insert AFTER INSERT ON sample BEGIN INSERT INTO log VALUES(NEW.k); END")
          for (const [key, val] of [
            ["integer", "1"],
            ["real", "1.0"],
            ["text", "'1'"],
            ["null", "NULL"],
            ["empty", "''"],
            ["nul", "CAST(x'610062' AS TEXT)"],
            ["invalid", "CAST(x'EDA080' AS TEXT)"],
            ["long", "printf('%05000d',1)"],
          ]) {
            sql.exec(`INSERT INTO sample VALUES(?,${val},9223372036854775807,x'00FF00')`, key)
          }
          sql.exec("DELETE FROM log WHERE rowid=2")
        })
        s.kv.put("written", true)
        await s.put("name", { b: 1, a: ["cell", null, "\u0000", "\ud800"] })
        if (url.searchParams.has("alarm")) await s.setAlarm(Number(url.searchParams.get("alarm")))
        break
      case "/read":
        return Response.json({
          id: ctx.id.toString(),
          rows: [
            ...sql.exec(
              "SELECT k,typeof(v) AS t,hex(v) AS value,CAST(big AS TEXT) AS big,hex(payload) AS payload FROM sample ORDER BY k",
            ),
          ],
          log: [...sql.exec("SELECT rowid,msg FROM log ORDER BY rowid")],
          name: await s.get("name"),
          written: s.kv.get("written"),
          alarm: await s.getAlarm(),
        })
      case "/rounding":
        return Response.json(sql.exec("SELECT 9223372036854775807 AS n").one().n.toString())
      case "/write":
        sql.exec("INSERT INTO sample VALUES('after',2.0,0,NULL)")
        break
      case "/imports":
        return Response.json(this.imports)
      case "/fired":
        return Response.json(s.kv.get("alarm-fired") === true)
      case "/stale":
        sql.exec("CREATE TABLE stale(value)")
        s.kv.put("stale", true)
        await s.setAlarm(Date.now() + 86400000)
        break
      case "/fresh":
        sql.exec("CREATE TABLE fresh(value)")
        break
      case "/invalid-kv":
        s.kv.put("bad", new Date())
        break
      case "/auto":
        sql.exec("CREATE TABLE auto(id INTEGER PRIMARY KEY AUTOINCREMENT)")
        break
      case "/generated":
        sql.exec("CREATE TABLE generated(x,y AS (x+1))")
        break
      case "/virtual":
        sql.exec("CREATE VIRTUAL TABLE search USING fts5(content)")
        break
      case "/prepare-pair":
        sql.exec("CREATE TABLE a(n INTEGER)")
        sql.exec("CREATE TABLE b(n INTEGER)")
        sql.exec("INSERT INTO a VALUES(0)")
        sql.exec("INSERT INTO b VALUES(0)")
        break
      case "/bump":
        s.transactionSync(() => {
          sql.exec("UPDATE a SET n=n+1")
          sql.exec("UPDATE b SET n=n+1")
        })
        break
      case "/bulk":
        sql.exec("CREATE TABLE bulk(id INTEGER PRIMARY KEY, payload BLOB)")
        sql.exec(
          "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<50000) INSERT INTO bulk SELECT i,zeroblob(400) FROM n",
        )
        break
      case "/wipe":
        await s.deleteAlarm()
        await s.deleteAll()
        break
      default:
        return new Response("not found", { status: 404 })
    }
    return Response.json({ ok: true })
  }
}
