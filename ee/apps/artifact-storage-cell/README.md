# Artifact storage on celld

OpenWork Den keeps each artifact's saved data in a separate SQLite Durable Object on [celld](https://github.com/denoland/celld). The Worker routes to a cell named `<organizationId>/<appId>`. Den authenticates users, checks their permissions, and authors all SQL. This is a private service, not an end-user SQL API. Keep the Worker and celld's operator listener off public networks.

celld is the default cell host. The same Worker also [runs on workerd](#run-on-workerd). Use this HTTP service outside dev mode; Den's local SQLite backend is available only with `OPENWORK_DEV_MODE=1`.

## HTTP contract

All `/v1/databases` routes require `Authorization: Bearer <token>` matching `ARTIFACT_STORAGE_TOKEN`. Storage routes return 503 if the binding is missing or shorter than 24 characters. `/health` is liveness only and responds `200 { "ok": true }` even if storage is not configured.

| Method and path | JSON request | Success |
| --- | --- | --- |
| `POST /v1/databases/:organizationId/:appId/query` | `{ schema, statement }` | `200 { rows }` |
| `POST /v1/databases/:organizationId/:appId/write` | `{ schema, statements }` | `200 { changes, sizeBytes }` |
| `DELETE /v1/databases/:organizationId/:appId` | None | `204` (also when already absent) |

IDs must match `^[a-z]{2,12}_[0-9a-z]{26}$`. A statement is `{ sql: string, params?: (string \| number \| null)[] }`; row values use the same types. Den only sends read-only statements to `query`. The Worker does not sandbox the Den service token to read-only SQL. POST bodies are limited to 1 MiB, each statement list to 64 entries, and query results to 2,000 rows. Errors are JSON `{ error, message }`: invalid inputs and SQLite errors are 400 (`sql_error` for SQLite), oversized bodies 413, and bad credentials 401.

`schema` is `{ version: number, statements: string[] }` with idempotent DDL. The cell applies it before SQL on the first access to a written database in an activation, and again when a higher version arrives. A write applies DDL and the batch in one synchronous transaction. `changes[i]` counts rows written by statement `i`; `sizeBytes` is the cell's SQLite `databaseSize`, which includes runtime overhead. Reads of cells without a committed write return `rows: []` without initializing the user schema; celld may still create the cell on that first event. `deleteAll()` clears the active cell's storage, including the first-write marker; it does not promise physical erasure from retained history or backups.

Den exports by reading `sqlite_schema` (available on celld v0.6.3), excluding `sqlite_*`, `_cf_*`, and `_litestream_*`, then rebuilding ordinary tables, indexes and row values in a standalone SQLite file. No committed write or no user tables means `null`, not an empty SQLite file. A database with tables but zero rows exports its schema. This is a logical export, not a byte-for-byte copy or a snapshot across concurrent writes. It does not preserve views, triggers, or implicit row IDs of tables without an explicit integer primary key. Pause writes for a consistent export.

## Run locally

From this package, after `pnpm install` at the repository root, create `.dev.vars` (ignored) with a random, 24+ character token and run celld v0.6.3:

```sh
(umask 077; printf 'ARTIFACT_STORAGE_TOKEN=%s\n' "$(openssl rand -hex 32)" > .dev.vars)
CELLD_ESBUILD="$PWD/node_modules/.bin/esbuild" celld dev . --port 9876
```

Set these variables in Den, using the same token:

```dotenv
DEN_ARTIFACT_STORAGE_BACKEND=celld
DEN_ARTIFACT_STORAGE_CELLD_URL=http://127.0.0.1:9876
DEN_ARTIFACT_STORAGE_CELLD_TOKEN=<same token as ARTIFACT_STORAGE_TOKEN>
```

State is in `.celld/dev` and survives normal restarts. `--clean` deletes it. To run both backend contracts and verify restart persistence using a separate temporary project, from the repo root:

```sh
CELLD_BIN=/path/to/celld pnpm --filter @openwork-ee/artifact-storage-cell test:celld
```

## Deploy to a fleet

A fleet runs one app. Give artifact storage its own celld node(s) and S3-compatible bucket or dedicated bucket prefix; do not deploy this to the headless runner's fleet prefix. Configure the nodes to read the same bucket/prefix. Keep `openwork-artifact-storage` and `ArtifactDatabase` stable: changing either orphans existing databases.

`celld deploy` does not read `.dev.vars` or turn shell environment variables into bindings: the token has to be in `vars.ARTIFACT_STORAGE_TOKEN` of the Wrangler config it is given. `scripts/celld-deploy.sh` does that in a private staging copy inside this package (`.deploy.*`, ignored by git) that it deletes afterwards, and prints only the deployed version. celld's version is a hash of the bundle, and the bundle names its modules by their path from the staging copy, so the same source gives the same version from any checkout. Give it the fleet's object-store credentials and settings and the token from your secret store, as a file:

```sh
CELLD_BIN=/path/to/celld CELLD_BUCKET=s3://bucket/artifact-storage ARTIFACT_STORAGE_TOKEN_FILE=/path/to/token \
  pnpm --filter @openwork-ee/artifact-storage-cell deploy:celld
```

For a custom S3 endpoint and region, set `S3_ENDPOINT` and `AWS_REGION`. Add `--dry-run` to bundle and print the version without writing. Treat the deployment bucket as sensitive: it holds the Worker configuration, token included. Point `DEN_ARTIFACT_STORAGE_CELLD_URL` at the protected fleet address and set `DEN_ARTIFACT_STORAGE_CELLD_TOKEN` to match.

Running nodes adopt a new version from the bucket and log `deployment_adopted`, as the runner's do, with no restart. A fleet you run yourself gets a new Worker only when you run the script again, so run it whenever this package changes.

Before a fleet gets a new Worker, prove it on a throwaway bucket prefix. `preflight:celld` deploys there with a random token, serves it from one real node, checks the HTTP contract (`scripts/celld-smoke.mjs`), restarts the node with an empty disk and reads the same rows back from the bucket. Remove the prefix afterwards:

```sh
CELLD_BIN=/path/to/celld CELLD_BUCKET=s3://bucket/ci/<unique> pnpm --filter @openwork-ee/artifact-storage-cell preflight:celld
```

### OpenWork Cloud's fleet

`.github/workflows/celld-artifact-storage-deploy.yml` deploys OpenWork Cloud's fleet on every `dev` push that changes this package or a workspace package it depends on. It bundles the Worker and compares the version with the one the fleet runs; when they are the same it writes nothing. Otherwise it runs the preflight, deploys, and waits until every node has logged adopting the new version (`scripts/celld-wait-adopted.mjs`). Run it by hand from the Actions tab to deploy without a push.

The token is kept in one place, the fleet's Render service, and the workflow reads it from there. It also reads Den's copy and stops if the two differ, because that deploy would lock Den out of saved data. To rotate the token: change it on the fleet's service, run the workflow by hand with `allow_token_change`, then change Den's copy. Den is refused from the moment the nodes adopt the new deployment until its copy matches.

Run the nodes with the settings `ee/apps/headless-runner/OWNER-CELLS.md` recommends ("Recommended production settings"): at least two nodes, `CELLD_DURABILITY=bucket`, `CELLD_TTL_MS=60000`, an idle eviction time, LTX retention, and a shutdown grace longer than `CELLD_SHUTDOWN_TOTAL_MS`. OpenWork Cloud's fleet is checked every 15 minutes by `.github/workflows/celld-fleet-health.yml` and copied daily by `.github/workflows/celld-backup.yml`, beside the runner's.

For organization rollout, migration status, and flag retirement, see [Migrate artifact storage to workerd](../../../docs/features/workerd-cell-host/README.md).

## Run on workerd

From this package use Node 24.22.1 and workerd 1.20261202.1. Set `WORKERD_BIN` or put `workerd` on `PATH`.

```sh
pnpm dev:workerd --port 8787
```

The first run creates a random token at `.workerd/storage-token` (mode 0600). Later runs use the same token and disk. In Den's environment, set:

```sh
export DEN_ARTIFACT_STORAGE_WORKERD_URL=http://127.0.0.1:8787
export DEN_ARTIFACT_STORAGE_WORKERD_TOKEN="$(cat .workerd/storage-token)"
export DEN_ARTIFACT_STORAGE_WORKERD_SINCE='<ISO instant after all Den replicas were upgraded>'
```

Deploy Den everywhere first. In a later deploy, configure all three settings with a cutoff after that upgrade, then enable the feature for selected organizations. Unbound artifacts created before or within the cutoff second use primary. Never move the cutoff earlier: an old replica may have erased a binding. Moving it later only narrows new placements. Keep the primary backend configured. Den places new databases of eligible post-cutoff artifacts on the second host when the organization's [`workerdCellHost`](../../../docs/features/workerd-cell-host/README.md) feature is on; its workerd token must match that host's `ARTIFACT_STORAGE_TOKEN`. Den migrates existing celld bindings in the background when the organization enables the flag and both transfer credentials are configured. The flag does not route the runner. For the primary HTTP host, `DEN_ARTIFACT_STORAGE_CELL_URL` is the **app** listener; `DEN_ARTIFACT_STORAGE_CELL_TOKEN` must match its bearer. The `DEN_ARTIFACT_STORAGE_CELLD_URL` and `DEN_ARTIFACT_STORAGE_CELLD_TOKEN` aliases still work; values must match when both spellings are set. `sizeBytes` includes host-specific SQLite overhead, so the same rows can report different sizes. Den enforces its byte quota on encoded row data, not the reported file size. Change counts exclude index updates and writes performed by triggers.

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
4. For a fleet-wide primary cutover (outside `workerdCellHost`), only after every id verifies, change Den's `DEN_ARTIFACT_STORAGE_CELL_URL` and `DEN_ARTIFACT_STORAGE_CELL_TOKEN` to the new fleet's app URL and storage bearer. Resume Den on that fleet only. The URL does not migrate data. To go back after new writes, stop Den again, **refresh the inventory** (include new databases and reconcile deletions), back up both sides, reverse `--from`/`--to` and token names, copy with `--replace`, then verify before switching Den back. Retain the transfer bindings while organization migrations are enabled.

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
- Deploying a new version with `deploy:celld` while the fleet served: both nodes adopted it in place within about 20 seconds, and rows written under the old version were read, and added to, under the new one.

The workerd checks use loopback nodes and a local S3-compatible store. They cover an empty-disk restore, crash takeover (about 20 seconds), and graceful hand-off with no acknowledged row lost. They do not establish production latency, sustained load, bucket-loss recovery, erasure from retained history, token rotation, or a Den export near the size cap.
