# Artifact storage on workerd

Den stores each artifact's saved data in a SQLite Durable Object named `<organizationId>/<appId>`. Den authenticates members and authors the SQL. Run the artifact Worker on a private workerd fleet. Local Den development can also use SQLite on disk. See [fleet operations and celld retirement](./OPERATIONS.md).

## HTTP contract

All `/v1/databases` routes require `Authorization: Bearer <token>` matching `ARTIFACT_STORAGE_TOKEN`. Storage routes return 503 if the binding is missing or shorter than 24 characters. `/health` is liveness only and responds `200 { "ok": true }` even if storage is not configured.

| Method and path | Request | Success |
| --- | --- | --- |
| `POST /v1/databases/:organizationId/:appId/query` | `{ schema, statement }` | `200 { rows }` |
| `POST /v1/databases/:organizationId/:appId/write` | `{ schema, statements }` | `200 { changes, sizeBytes }` |
| `GET /v1/databases/:organizationId/:appId/drive-app/:sha256` | None | Exact cached app bytes or `412` on a miss |
| `PUT /v1/databases/:organizationId/:appId/drive-app/:sha256` | Verified app manifest bytes | `204` |
| `POST /v1/databases/:organizationId/:appId/drive` | `{ action, schema, head, ... }` | `200 { rows }` or `412` when the database needs restoring |
| `DELETE /v1/databases/:organizationId/:appId` | None | `204` (also when already absent) |

IDs must match `^[a-z]{2,12}_[0-9a-z]{26}$`. A statement is `{ sql: string, params?: (string \| number \| null)[] }`; row values use the same types. Den only sends read-only statements to `query`. The Worker does not sandbox the Den service token to read-only SQL. POST bodies are limited to 1 MiB, each statement list to 64 entries, and query results to 2,000 rows. Errors are JSON `{ error, message }`: invalid inputs and SQLite errors are 400 (`sql_error` for SQLite), oversized bodies 413, and bad credentials 401.

`schema` is `{ version: number, statements: string[] }` with idempotent DDL. The cell applies it before SQL on the first access to a written database in an activation, and again when a higher version arrives. A write applies DDL and the batch in one synchronous transaction. `changes[i]` counts rows written by statement `i`; `sizeBytes` is the cell's SQLite `databaseSize`, which includes runtime overhead. Reads of cells without a committed write return `rows: []` without initializing the user schema; celld may still create the cell on that first event. `deleteAll()` clears the active cell's storage, including the first-write marker; it does not promise physical erasure from retained history or backups.

Den exports by reading `sqlite_schema` (available on celld v0.6.3), excluding `sqlite_*`, `_cf_*`, and `_litestream_*`, then rebuilding ordinary tables, indexes and row values in a standalone SQLite file. No committed write or no user tables means `null`, not an empty SQLite file. A database with tables but zero rows exports its schema. This is a logical export, not a byte-for-byte copy or a snapshot across concurrent writes. It does not preserve views, triggers, or implicit row IDs of tables without an explicit integer primary key. Pause writes for a consistent export.

## Drive-backed artifacts

Den owns the published file versions and authorizes access. The worker caches one app manifest in memory per artifact and checks its SHA-256 digest. The app endpoint allows 2 MiB of source and compiled content plus 4 KiB of metadata. SQL requests keep their 1 MiB limit.

The `drive` endpoint checks a generation, file digest and row count. A `query` runs only when the worker holds that version. Den can `restore` a missing database in ordered pages of typed rows. The final page installs the rows and generation atomically. An `advance` applies an already committed change against its exact base. A failed replay triggers restoration on the next read. The worker refuses older generations, conflicting digests and ordinary writes to a Drive database. Den continues to serve app HTML through the authenticated MCP resource.

## Run on workerd

From this package use Node 24.24.0 and workerd 1.20261205.1. Set `WORKERD_BIN` or put `workerd` on `PATH`.

```sh
pnpm dev:workerd --port 8787
```

The first run creates a random token at `.workerd/storage-token` (mode 0600). Later runs use the same token and disk. In Den's environment, set:

```sh
export DEN_ARTIFACT_STORAGE_BACKEND=workerd
export DEN_ARTIFACT_STORAGE_WORKERD_URL=http://127.0.0.1:8787
export DEN_ARTIFACT_STORAGE_WORKERD_TOKEN="$(cat .workerd/storage-token)"
```

First saves use workerd. The registry pins later operations to that database. During an upgrade from celld follow the [drain procedure](./OPERATIONS.md#retire-an-existing-celld-artifact-fleet) before removing the source service.

### Publish and serve

Give workerd its own private `CELL_HOST_BUCKET=s3://bucket/prefix`, separate from celld. On publishers and nodes set `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and, for a custom endpoint, `AWS_ENDPOINT_URL`. Supply the publisher's `ARTIFACT_STORAGE_TOKEN_FILE` or `ARTIFACT_STORAGE_TOKEN` from your secret store. To keep a bundle, `node scripts/workerd-bundle.mjs <private-directory>` writes `index.js` and `wrangler.json`; both hosts accept that directory. The config and published version contain the token.

```sh
pnpm test:workerd                                  # Den's tests and a local disk restart
CELL_HOST_BUCKET=s3://bucket/ci pnpm preflight:workerd  # disposable subprefix; remove it afterwards
pnpm deploy:workerd --dry-run                      # compile only, no version yet
pnpm deploy:workerd                                # prints version and catalog revision
```

Run each node with its own writable directory, the fleet's bucket settings and the same random peer key (`WORKERD_CLUSTER_KEY_FILE` or `WORKERD_CLUSTER_KEY`, at least 32 bytes). Keep the peer listener on a private encrypted network. Put TLS and access controls in front of the app listener.

```sh
pnpm exec cell-host node --service openwork-artifact-storage --bucket "$CELL_HOST_BUCKET" \
  --listen 10.0.0.11:8080 --cluster-addr 10.0.0.11:7000 --data-dir /var/lib/artifact-cell
pnpm exec cell-host ready --cluster-addr 10.0.0.11:7000 --url http://10.0.0.11:8080
```

**Publishing does not update running nodes.** Roll them one at a time with SIGTERM and check readiness and the app before continuing. An acknowledged write on this fleet has reached the bucket. A graceful stop hands off cells; recovery after a crash can take about 20 seconds for the lease to expire. A lost response does not establish whether a write committed. See the [cell host guide](../../packages/cell-host/README.md) for supervisor and network settings.

### Move databases, back up and restore

1. Run the same app/schema at both endpoints. Set a separate, high-entropy `CELL_TRANSFER_TOKEN` (32+ characters) on each Worker, distinct from the storage bearer. This token allows reading and replacing **every database**. On workerd include it at publish time and roll the nodes. On celld, for the move, build a private bundle with `scripts/workerd-bundle.mjs` and deploy its `wrangler.json` with `celld deploy` to the existing celld fleet. Check adoption before starting. Never copy SQLite files or point workerd at a celld bucket prefix.
2. Stop Den's requests to the artifact fleet, including background deletes, on every instance. Wait for in-flight writes to finish. Keep both fleets fenced until verified. Inventory the `ArtifactDatabase` ids on the source (`celld cell list` or `pnpm exec cell-host cells --bucket "$CELL_HOST_BUCKET" --script openwork-artifact-storage --class ArtifactDatabase`). Cross-check against Den's registry. With one `<organizationId>/<appId>` per line in `names.txt`, derive the matching ids with:

   ```sh
   pnpm exec cell-host ids --script openwork-artifact-storage --class ArtifactDatabase --names-file names.txt > ids-and-names.tsv
   cut -f1 ids-and-names.tsv > cells.txt
   ```

3. Set `OLD` and `NEW` to the protected app origins, and export their transfer credentials as `OLD_TRANSFER` and `NEW_TRANSFER`. Take a backup first (below). These commands assume Bash:

   ```bash
   move=(--from "$OLD" --from-token-env OLD_TRANSFER --to "$NEW" --to-token-env NEW_TRANSFER --ids-file cells.txt)
   pnpm exec cell-transfer copy "${move[@]}" --dry-run
   pnpm exec cell-transfer copy "${move[@]}"
   pnpm exec cell-transfer verify "${move[@]}"
   ```

   Stop on any failure. The dry run checks source manifests without creating destination cells. Copy refuses a nonempty destination by default. After an ambiguous import, verify before retrying.
4. When upgrading Den from celld, follow the [retirement procedure](./OPERATIONS.md#retire-an-existing-celld-artifact-fleet) to reconcile bindings. After new writes, a rollback requires a fresh verified reverse copy.

For a backup and restore, use a new private archive directory and an empty destination. Keep the full archive encrypted and access-controlled. Each cell is a snapshot, not the whole fleet at one instant. The archive includes the Worker's first-write marker; Den's user-facing SQLite export is not a transfer archive.

```sh
pnpm exec cell-transfer export --from "$OLD" --from-token-env OLD_TRANSFER --ids-file cells.txt --out backup
pnpm exec cell-transfer import --to "$NEW" --to-token-env NEW_TRANSFER --in backup
pnpm exec cell-transfer verify --to "$NEW" --to-token-env NEW_TRANSFER --in backup
```

This Worker caps transfer at **64 MiB of uncompressed NDJSON per cell**. The default Den payload quota is 20 MiB; transfer adds schema, row metadata and base64 text. The extra headroom is not a guarantee for every row shape or a 1 GiB custom Den quota. On `413 cell_too_large`, do not skip the cell or switch Den. Keep the source, or reduce its data with the owner's approval and repeat the inventory and checks. Larger non-destructive moves require a separately tested larger-memory or chunked transfer; increasing Den's quota or compressing the backup does not change this limit. See [format and limitations](../../packages/cell-host/src/transfer/README.md) for unsupported schemas and restore failure handling.

Run `CELLD_BIN=/path/to/celld WORKERD_BIN=/path/to/workerd pnpm test:cell-move` to exercise copy in both directions, archive restore and Den's paged SQLite export on both hosts. These checks use local processes, not production infrastructure. A host move does not provision a fleet, migrate Den's registry, provide live dual writes or erase retained backups.

## Verified and not yet proven

Verified on celld v0.6.3 on macOS arm64: the HTTP backend contract, paged export to a readable SQLite file, and survival of an acknowledged row across a normal single-node `celld dev` restart using the local object store.

Verified on celld v0.6.3 against a real S3-compatible bucket (Cloudflare R2, a dedicated prefix), on 27 November 2026:

- The backend contract and Den's storage service tests against one node on the bucket, and an acknowledged row read back by a fresh node with an empty disk.
- A two-node fleet on Linux x64 behind a private address: requests without the token or with a wrong one are refused (401); from the same private network a write is acknowledged in about 0.3 s (p95 0.36 s, the bucket write included) and a read in about 4 ms; 30 writes at once all succeed.
- One database filled to 18.6 MiB, just under Den's default 20 MiB cap, then read back in pages (294 rows in 0.5 s).
- Stopping and starting every node at once: both were serving again in about 15 seconds with every acknowledged row intact.
- Deleting a database (204), after which its tables are gone.
- Deploying a new version to the previous celld fleet while it served: both nodes adopted it in place within about 20 seconds, and rows written under the old version were read, and added to, under the new one.

The workerd checks use loopback nodes and a local S3-compatible store. They cover an empty-disk restore, crash takeover (about 20 seconds), and graceful hand-off with no acknowledged row lost. They do not establish production latency, sustained load, bucket-loss recovery, erasure from retained history, token rotation, or a Den export near the size cap.
