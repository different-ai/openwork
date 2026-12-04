# Moving and backing up cells

`cell-transfer` copies **one logical cell at a time** through its worker. It does not copy a live SQLite file, a bucket prefix, a deployment or WebSocket sessions. Keep the same script and class names. On workerd set `uniqueKey` to `cells:v1:<UTF-8 byte length of script>:<script>:<class>`. The namespace must accept the original id; importing under a different id is never permitted.

## Host move

1. Deploy the same app/schema version on both hosts. Enable `CELL_TRANSFER_TOKEN` separately on each, using high-entropy secrets of at least 32 characters. Supply the corresponding client credentials through environment variables (below, `OLD_TRANSFER` and `NEW_TRANSFER`). Use trusted HTTPS endpoints outside loopback; the bearer gives read and destructive write access to **all** cells in this namespace. Do not put it in a URL, archive or command argument.
2. Make an inventory for this class from `celld cell list` or the workerd inventory. In `cells.txt` use one bare 64-hex id or `Class:<id>` per line. Blank lines and lines beginning with `#` are ignored; ids are deduplicated case-insensitively. The class prefix labels the id, not a second namespace: use a separate invocation per app.
3. Drain client traffic, background writers and cross-cell jobs. Fence side effects on both fleets, **including alarm handlers**. Transfer preserves the deadline, not exactly-once delivery. Both copies can fire; an overdue alarm can run immediately after the import. If the app has no way to fence those effects, wait for outstanding alarms/jobs to finish before moving it. A per-cell snapshot is not an atomic fleet snapshot.
4. Plan, then copy, then verify again before switching the app URL. Here `OLD` and `NEW` are the origins, without credentials or paths.

   ```sh
   cell-transfer copy --from "$OLD" --from-token-env OLD_TRANSFER --to "$NEW" --to-token-env NEW_TRANSFER --ids-file cells.txt --dry-run
   cell-transfer copy --from "$OLD" --from-token-env OLD_TRANSFER --to "$NEW" --to-token-env NEW_TRANSFER --ids-file cells.txt
   cell-transfer verify --from "$OLD" --from-token-env OLD_TRANSFER --to "$NEW" --to-token-env NEW_TRANSFER --ids-file cells.txt
   ```

   The dry run reads source manifests and authenticates to destination health; it does not send an import or create a destination cell. `copy` checks the source manifest against the export, the PUT result and fresh manifests. A nonzero exit means stop: inspect the per-cell failures. A lost PUT response is ambiguous: run `verify` for that id before retrying. Retry only failed ids; do not replace a healthy live cell to make a batch retry pass.
5. Switch traffic only after all cells verify. Unfence the destination only; keep the old host fenced. Take a new backup before removing the old fleet. To move back after accepting writes, fence the new writer, back up both sides, **reverse source and destination**, then copy with `--replace` and verify. Merely switching the URL back loses newer writes. Disable the transfer token when finished.

## Archive and restore

```sh
cell-transfer export --from "$OLD" --from-token-env OLD_TRANSFER --ids-file cells.txt --out backup
cell-transfer import --in backup --to "$NEW" --to-token-env NEW_TRANSFER --dry-run
cell-transfer import --in backup --to "$NEW" --to-token-env NEW_TRANSFER
cell-transfer verify --in backup --to "$NEW" --to-token-env NEW_TRANSFER
```

Use a new or empty private directory. `export` writes `<id>.ndjson.gz` and, only if every cell succeeds, `index.json` with source origin, ISO timestamp, ids, digests, rows, table counts and uncompressed byte lengths. Partial directories are not restorable archives. `import` and archive `verify` decompress and hash the **actual files**, not just the index. Restore into an empty compatible namespace. `verify --in` can select a subset with `--ids-file`; live-to-live `verify` requires an inventory because the transfer API cannot enumerate ids. `--replace` on `copy`/`import` authorizes deletion of existing contents. Back them up first. Store backups encrypted and access-controlled: gzip and SHA-256 are neither encryption nor proof of authorship. Do not restore an archive of unknown origin; it contains executable SQLite schema.

All four commands support `--json` and `--concurrency N` (default 2, range 1–16). `--dry-run` also works on export (creates no files). The final summary counts input cells, successful tables/rows/uncompressed bytes, and failed cells. Per-cell errors never contain remote response bodies. GET connection failures and transient HTTP 429/502/503/504 get up to two retries. PUT is never retried automatically. An archive/manifest mismatch, unsupported state or any failed cell exits nonzero.

## Worker API and HTTP

Call `cellTransfer.route(request, { token: env.CELL_TRANSFER_TOKEN, namespace })` before normal worker routing. It returns `null` outside `/cell-transfer/`; otherwise return its promise. In the object, dispatch `cellTransfer.isCellRequest(request)` before normal routes to `cellTransfer.handle(request, ctx, { token, untouched, afterImport, maxBytes })`. Both sides authenticate `Authorization: Bearer …` using a timing-safe comparison of fixed-size SHA-256 hashes. No internal header stands in for this check. Unset/short tokens disable the endpoint (404); invalid bearers get 401, malformed or foreign namespace ids 400. Error bodies have `error` and `message`.

| Method and path under `/cell-transfer/v1/` | Result |
| --- | --- |
| `GET health` | `{ "ok": true, "version": 1 }` |
| `GET cells/<id>/manifest` | `version`, `id`, `tables: [{name, rows, digest}]`, `schemaDigest`, `kv: {entries, digest}`, `alarm`, `digest`. `X-Cell-Transfer-Bytes` gives the exact export length. |
| `GET cells/<id>/export` | `application/x-ndjson`; the complete verified snapshot described below. |
| `PUT cells/<id>/import[?replace=1]` | Reads the entire archive, checks framing, id and digest before touching storage, then returns a fresh manifest computed **at the destination**. |

`untouched()` is optional. Return true only if the existing schema and every SQL row are exactly the app's pristine initialization state. Even then, a KV entry or alarm blocks import without `replace=1`. Otherwise, any user schema, key or alarm yields 409 `cell_not_empty`. Clearing explicitly deletes the alarm, calls `deleteAll()`, then drops surviving user schema: on celld 0.6.3 `deleteAll()` leaves views behind. Schema, rows and KV load inside one synchronous storage transaction. Alarm installation and verification follow under the same concurrency block. `afterImport()` runs after digest equality, before admitting more requests; invalidate cached app state there. A rejected or truncated input cannot start a clear. A storage/constraint/destination-digest failure **after** clearing does not roll back the old destination: the failed restore is cleared for retry. Keep a prior backup. After a crash or transport error always verify; an import is not a distributed transaction.

## Canonical NDJSON, version 1

Each record is compact ECMAScript `JSON.stringify` output encoded in UTF-8, followed by one LF (including the last line). Record fields below are in serialization order. SHA-256 hashes are lowercase hex. The whole-cell digest hashes the exact bytes of all records up to, but **excluding**, `end`; it includes the id. Table, schema and KV digests use the same hash over just their row, schema or KV lines respectively. Empty sections hash the empty byte string.

1. `{type:"header",version:1,id}`.
2. `{type:"schema",kind,name,table,sql}`: non-null original `sqlite_schema.sql`, `type`, `name` and `tbl_name`, in ascending catalog rowid (creation order). Runtime names beginning `_cf_`, `_litestream_` or `sqlite_`, case-insensitive, and their associated schema are excluded. SQLite recreates implicit indexes from the table DDL. Catalog order, original DDL text and explicit index order matter.
3. `{type:"row",table,values}`: tables in schema order. Column order is `PRAGMA table_xinfo` order. For rowid tables the final value is the hidden rowid, even for a rowid alias primary key. This preserves observable rowids and deletion gaps. WITHOUT ROWID tables have no extra field. Sort by each declared column (`COLLATE BINARY`, then `typeof` to break numeric storage-class ties), with the hidden rowid only as a final tiebreaker. No ordering assumption about disk pages or index scan plans.

   | SQLite storage class | Wire value |
   | --- | --- |
   | NULL | `null` |
   | INTEGER | `["i","<signed decimal>"]`; cast to TEXT **inside SQLite** and restore with `CAST(? AS INTEGER)`. Both engines return the rounded JS number `9223372036854776000` for an uncast `9223372036854775807`. |
   | REAL | `["r",<finite JSON number>]`. Restore the binary64 significand and power-of-two scale as REAL arithmetic; integral REAL stays REAL. Nonfinite values and negative zero fail export. |
   | TEXT | `["t","<base64>"]`; bytes from `CAST(col AS BLOB)`, restored using `CAST(? AS TEXT)`. Empty, embedded NUL, and even invalid UTF-8 sequences are distinct and survive without decoding into a JS string. |
   | BLOB | `["b","<base64>"]`; RFC 4648 standard alphabet, with padding. |

4. `{type:"kv",key,value}`: entries from the sync SQLite-backed `storage.kv.list()` in ascending storage key order (UTF-8 bytes). This includes keys from asynchronous `storage.put`. Values are JSON trees: null, boolean, string, finite number except negative zero, dense arrays and plain objects. Arrays retain order. Object keys are sorted by JS string comparison before JSON serialization (integer-index keys serialize in ascending index order). Dates, binary values, unsupported numbers, sparse arrays, cyclic/shared references and other structured-clone-only values fail with the key name. JSON string escaping preserves lone UTF-16 surrogates in KV values.
5. `{type:"alarm",at}` with `getAlarm()` epoch milliseconds or null. Restore via `setAlarm`/`deleteAlarm`, not runtime tables.
6. `{type:"end",digest}`.

The importer replays DDL in original order. It loads a table's rows before installing its first explicit index or trigger; other rows load after the schema. Thus a restore never fires insert triggers for that table. Foreign keys are deferred during the transaction. Export refuses broken foreign keys and layouts that require a parent table or explicit parent unique index which is not yet available at the child's row-loading point. Views and ordinary rowid/WITHOUT ROWID tables are supported. V1 rejects virtual tables (including FTS shadow state), generated/hidden columns, tables shadowing all rowid aliases, and `AUTOINCREMENT`: restoring only `MAX(id)` would lose the `sqlite_sequence` high-water mark after deletes. Unsupported schema/value errors name the object; do not skip a failed cell when switching hosts. SQL extensions or limits unique to one runtime can still cause the other runtime to reject DDL.

## Consistency and size

Export and manifest read the alarm under `blockConcurrencyWhile`, then traverse schema, SQL rows and KV synchronously without yielding. Export materializes the response before releasing the block; network transmission need not hold it open. Two parallel writers that update related tables in one transaction cannot produce a half-old, half-new export. A later request can legitimately see a different digest.

The default `maxBytes` is **32 MiB uncompressed NDJSON per cell**, not SQLite file size. Over-limit snapshots/imports return 413 `cell_too_large` with the observed size (a lower bound when counting stops early). Manifest scans all rows but does not buffer the response data. Export needs O(encoded cell size) memory: budget for the encoded chunks, a contiguous response and runtime copies. Import retains encoded row lines and the per-table index until replay. Single values and SQLite's sort also cost memory. The CLI holds one uncompressed archive per active task (256 MiB CLI ceiling); reduce concurrency on memory-constrained hosts. Only raise the worker limit via trusted app configuration, after measuring representative data on both hosts.

Local reference: celld 0.6.3 to workerd 1.20261202.1, 50,000 rows × 400 payload bytes (20,000,000 payload bytes) produced **30,678,134** NDJSON bytes. In two consecutive local runs, celld export took 1.13–1.15 s and workerd import including rehash took 0.56–2.16 s. In reverse, workerd export took 0.16 s and celld replacement including rehash took 1.96–4.62 s. These figures are not cluster throughput guarantees. Run `node --test --test-concurrency=1 test/local/transfer.test.mjs` in this package with `CELLD_BIN`, `WORKERD_BIN`, `RUSTFS_BIN` and a workspace install to repeat the measurement. The fixture uses fixed loopback ports 18951–18955 and a throwaway local bucket.
