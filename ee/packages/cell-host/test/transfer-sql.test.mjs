import test from "node:test"
import assert from "node:assert/strict"
import { DatabaseSync } from "node:sqlite"
import { schemaOf, rowsOf, insertRows, checkSchema } from "../src/transfer/sql.ts"

function database() {
  const db = new DatabaseSync(":memory:")
  const sql = {
    exec(stmt, ...args) {
      const prepared = db.prepare(stmt),
        binds = args.map((b) => (b instanceof ArrayBuffer ? new Uint8Array(b) : b))
      const rows = prepared.all(...binds)
      return {
        [Symbol.iterator]: () => rows[Symbol.iterator](),
        *raw() {
          prepared.setReturnArrays(true)
          for (const row of prepared.iterate(...binds))
            yield row.map((v) => (v instanceof Uint8Array ? Uint8Array.from(v).buffer : v))
        },
      }
    },
  }
  return { db, sql }
}

test("typed columns, hidden rowids, byte-preserving TEXT and exact integers round trip", () => {
  const a = database(),
    b = database()
  try {
    a.db.exec(`CREATE TABLE "odd'name"(v, "_rowid_" TEXT);
      INSERT INTO "odd'name"(rowid,v) VALUES(90,1),(3,1.0),(15,'1'),(52,NULL),(48,X''),(21,''),(4,9223372036854775807),(5,-9223372036854775808),(71,CAST(x'610062' AS TEXT)),(76,CAST(x'EDA080' AS TEXT));`)
    const [s] = schemaOf(a.sql),
      rows = [...rowsOf(a.sql, s.name)]
    assert.deepEqual(
      rows.map((r) => r.values[0]),
      [
        null,
        ["i", "-9223372036854775808"],
        ["i", "1"],
        ["r", 1],
        ["i", "9223372036854775807"],
        ["t", ""],
        ["t", "MQ=="],
        ["t", "YQBi"],
        ["t", "7aCA"],
        ["b", ""],
      ],
    )
    b.db.exec(s.sql)
    insertRows(
      b.sql,
      s.name,
      rows.map((x) => JSON.stringify(x)),
    )
    assert.deepEqual([...rowsOf(b.sql, s.name)], rows)
    assert.deepEqual(schemaOf(b.sql), [s])
  } finally {
    a.db.close()
    b.db.close()
  }
})
test("finite binary64 values restore exactly, including subnormals and the largest finite real", () => {
  const { db, sql } = database()
  try {
    db.exec("CREATE TABLE f (x)")
    const reals = [
      Number.MIN_VALUE,
      -Number.MIN_VALUE,
      Number.MAX_VALUE,
      2 ** -1022,
      -0.1,
      Math.PI,
      0.9999999999999999,
      2 ** 70,
    ]
    insertRows(
      sql,
      "f",
      reals.map((x, i) =>
        JSON.stringify({
          values: [
            ["r", x],
            ["i", String(i + 1)],
          ],
        }),
      ),
    )
    const records = db.prepare("SELECT typeof(x) AS type, x FROM f ORDER BY rowid").all()
    assert.deepEqual(
      records.map((r) => r.x),
      reals,
    )
    assert.ok(records.every((r) => r.type === "real"))
  } finally {
    db.close()
  }
})

test("catalog preserves interleaved creation order, not index or table name order", () => {
  const { db, sql } = database()
  try {
    db.exec(
      "CREATE TABLE z (k PRIMARY KEY) WITHOUT ROWID; CREATE INDEX b ON z(k); CREATE TABLE a (id); CREATE VIEW v AS SELECT * FROM z; CREATE TRIGGER log AFTER INSERT ON z BEGIN INSERT INTO a VALUES(NEW.k); END; CREATE TABLE _cf_test(x);",
    )
    assert.deepEqual(
      schemaOf(sql).map((s) => s.name),
      ["z", "b", "a", "v", "log"],
    )
  } finally {
    db.close()
  }
})
test("non-portable SQL features and multi-statement DDL are refused by name", () => {
  const { db, sql } = database()
  try {
    db.exec("CREATE TABLE seq(id INTEGER PRIMARY KEY AUTOINCREMENT)")
    assert.throws(() => schemaOf(sql), /seq: AUTOINCREMENT/)
    db.exec("CREATE TABLE gen(x, result AS(x+1) STORED)")
    assert.throws(() => [...rowsOf(sql, "gen")], /gen.result/)
    assert.throws(
      () => checkSchema({ kind: "table", name: "v", table: "v", sql: "CREATE VIRTUAL TABLE v USING fts5(t)" }),
      /v: virtual tables/,
    )
    assert.throws(
      () => checkSchema({ kind: "table", name: "a", table: "a", sql: "CREATE TABLE a(x); SELECT 1" }),
      /Multiple schema statements/,
    )
  } finally {
    db.close()
  }
})

test("nullable and nonleading primary keys retain the full canonical order", () => {
  const { db, sql } = database()
  try {
    db.exec(`CREATE TABLE nullable(k TEXT PRIMARY KEY, v TEXT);
      INSERT INTO nullable VALUES(NULL,'b'),(NULL,'a'),(NULL,'a');
      CREATE TABLE trailing(v TEXT, k TEXT NOT NULL PRIMARY KEY);
      INSERT INTO trailing VALUES('b','a'),('a','b');`)
    const rowids = (name) => [...rowsOf(sql, name)].map((row) => row.values.at(-1)[1])
    assert.deepEqual(rowids("nullable"), ["2", "3", "1"])
    assert.deepEqual(rowids("trailing"), ["2", "1"])
  } finally {
    db.close()
  }
})
