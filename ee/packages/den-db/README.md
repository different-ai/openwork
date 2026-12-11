# den-db

`@openwork-ee/den-db` owns the Den database schema and migration history.

## Canonical workflow

- Keep schema changes in `src/schema/**`.
- Keep generated SQL migrations in `drizzle/`.
- Always generate new migrations with Drizzle from this package.
- Do not create migrations from `den-api`, `den-controller`, or other apps.

## How Den stores an organization's default model

An admin saves the model for everyone with `PUT /v1/org/default-model/everyone`.
The response and the settings page's next `GET /v1/org/default-model` both
need to show the saved choice.

| Database decision | How the default model works |
| --- | --- |
| Tenant key | The route takes `organization_id` from the caller's verified organization membership. It requires `inference.manage` to save and `inference.view` to read. Two organizations can each have an `everyone` default. |
| Lookup index | The unique index `org_default_model_scope (organization_id, scope_key)` matches the save's two equality predicates. The settings query filters on the leading `organization_id` column to load all defaults for that organization. A team override uses the team ID as its scope key. |
| Duplicate writes | The transaction locks the matching row with `SELECT … FOR UPDATE`, updates it in place, or inserts it when absent. The unique index enforces one row per organization and scope. The route retries once on a duplicate-key error. Repeating a save keeps the same row ID, though its update timestamp can change. Saving `null` removes that scope's default. |
| Read routing | The write transaction runs on the primary. Both the PUT response and the separate settings GET call `listDefaultModelSettings`, which reads defaults, teams, and memberships through `db.$primary`. A new GET cannot rely on the previous request's write to select the primary. |

The [schema](src/schema/default-models.ts), [store](../../apps/den-api/src/default-model.ts),
and [HTTP routes](../../apps/den-api/src/routes/org/default-model.ts) implement the example.
The [API test](../../apps/den-api/test/api/org-default-model.api.test.ts) saves
different defaults in two organizations, holds the replica at its pre-write
snapshot, and checks the immediate GET and the row ID after a repeated PUT.
It also checks that another organization's owner cannot read or clear the setting.

## Install or upgrade Den

| Database and starting state | What to run | What happens |
| --- | --- | --- |
| Local MySQL | Run `pnpm dev:web-local`. To inspect first, set a loopback `DATABASE_URL` and run `pnpm --dir ee/packages/den-db db:migrate:local --check`. | On first startup, the runner replays from the historical foundation. On upgrade, it checks the schema and journal before applying pending SQL. It runs repairs and verifies the final schema and receipts before services start. Stop other connections before applying. See [local startup safety](#local-startup-safety). |
| Hosted PlanetScale | The [Den DB Migrate workflow](../../../.github/workflows/den-db-migrate.yml) runs on selected pushes to `dev`, on a schedule, or by manual dispatch. | On the existing production branch it opens a DDL window for pending migrations, runs `db:migrate`, and restores safe migrations. Check the workflow result for confirmation that safe migrations were re-enabled. |
| Self-hosted Den, empty database | Run the release image's migration job before starting Den. It executes `node /app/ee/packages/den-db/dist/scripts/bootstrap.js`. | Bootstrap installs the image's current-schema snapshot and records the bundled migration history as its baseline. The historical chain starts by altering existing tables. |
| Self-hosted Den, existing database | Run the same migration job from the **new** release before rolling out its services. For a pending 0097, follow the [0097 upgrade preconditions](#production-0097-upgrade-preconditions) first. | Bootstrap checks recorded history and applies pending migrations. An existing schema without a journal or with an unknown history needs deliberate recovery. Inspect an interrupted migration before retrying. |

Hosted `db:migrate` applies journaled SQL, runs schema repairs, then reconciles
default permission sets. The workflow also runs reconciliation separately so
permission catalog changes take effect even when there is no pending migration.

### Supplementary text on self-hosted MySQL

On an empty database, packaged bootstrap preserves an existing `utf8mb4`
collation, including MySQL 8.4's `utf8mb4_0900_ai_ci`. When the database has a
legacy default, bootstrap changes the empty database to `utf8mb4_unicode_ci`
before creating any tables. The snapshot and later migrations inherit the same
default. If bootstrap cannot change it, ask the DBA to set the default on the
empty database before retrying. For example:

```sql
CREATE DATABASE openwork CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
```

With the Bitnami MySQL chart, set `primary.extraFlags` to
`--character-set-server=utf8mb4 --collation-server=utf8mb4_unicode_ci`. If using
its secondary instances, set `secondary.extraFlags` the same way. These flags
do not change the default of a database already on disk or convert its tables.

**Do not use a rolling upgrade to convert legacy or partially converted data.**
Take a restorable backup and fence every Den API, worker, importer, and external
writer before invoking the new bootstrap. With Helm, scale down old writers in a
separate step and suspend controllers that could restore them. The pre-upgrade
Job runs before the new release changes replica counts. Set
`migrations.writersStoppedForUtf8mb4=true` for that upgrade, or set
`DEN_DB_UTF8MB4_WRITERS_STOPPED=1` for standalone bootstrap, only after verifying
the fence. Reset the acknowledgement after the upgrade.

By default, bootstrap converts the seven plugin, marketplace, and config-object
text columns without changing their contents. Use this mode when upgrading from
a release that never folded text, such as v0.18.76. It does not change existing
table defaults, ID columns, or other tables. A repaired column can still differ
from its legacy table default.

If a release folded text before or during conversion, check a restored copy
against known-good content first. The old encoding did not tag pairs, so a match
could be literal private-use text rather than folded data. This also applies to
databases already converted on v0.18.79. Opt in to a rewrite only after verifying
that the matching pairs should be decoded. With writers fenced, set
`DEN_DB_UTF8MB4_DECODE_FOLDED=1` or `migrations.decodeFoldedUtf8mb4=true` in Helm.
Without that opt-in or a marker for an interrupted folded rewrite, bootstrap
leaves matching pairs unchanged.

Both conversion modes record a durable pending state before altering columns.
Bootstrap also recognizes legacy markers and records their pending state before
refusing an upgrade without the writer acknowledgement. A retry resumes the
recorded mode, even if all seven columns are already `utf8mb4`, and still
requires the acknowledgement. A charset-only retry preserves stored bytes unless
you explicitly opt in to decoding. If a rewrite detects a conflict or the final
scan finds a remaining pair, the Job fails and the fence remains in place. Verify
the fence before rerunning. Do not edit the control row or remove the marker
manually. Reset both flags after the maintenance run.

Den decodes historical folded pairs on reads, even after charset-only conversion.
This restores the original read behavior: two literal private-use characters
matching the reserved pair pattern also display as the corresponding Unicode
character. It does not modify the stored bytes.

Pre-migration checks inspect only target tables that already exist. After
migrations run, all seven target columns must be present. The packaged bootstrap
uses a dedicated connection that can replay early migration files containing
more than one SQL statement; it does not change the application connection.

The local migration runner also checks empty databases before writing migration
state. For an empty database with a legacy default, stop writers and set
`DEN_DB_UTF8MB4_WRITERS_STOPPED=1` before replay. The runner changes the empty
database default to `utf8mb4` before creating tables.

Before deploying the new TCP API, run the matching bootstrap even on an already
native database. It verifies the seven target columns and legacy marker state
under the migration account and initializes the reserved `text-repair` row in
`den_instance`. Do not run an older migration binary against this database after
that handoff. The runtime user needs `SELECT` on `den_instance` and access to the
seven target columns. It does not need any privilege on the temporary marker.

Den serves `/health` as soon as it listens. It returns 503 on `/ready` and other
API requests and does not start workers until the check passes. Each attempt has
a 15-second timeout. Den logs a warning after 15 seconds of startup delay and
keeps retrying transient errors and timeouts with a backoff capped at five
seconds. It becomes ready when MySQL recovers, without a restart. For
`query_failed` or `metadata_incomplete`, check the reported code and metadata
access. For `repair_incomplete` or `repair_state_unknown`, run the matching
bootstrap with the migration account before restarting. If a repair is pending,
keep writers fenced until it completes.

### Resuming an interrupted Helm or Cloud migration

Use a **single migration writer per database**. The Cloud workflow serializes
its own runs; do not run independent schema tools alongside it. For self-hosted
retries, verify the prior Job is stopped before starting a new one against the
same database. Inspect the last receipt and error first.

Helm and Cloud share a runner for pending migrations. It skips only supported
additive DDL that matches MySQL metadata: tables with all their declared columns
and inline keys, named indexes with exactly the declared key parts and
uniqueness, and simple independent `ADD [COLUMN]` clauses. A mismatched
existing definition stops the migration without recording its receipt; the
runner never ignores a duplicate-object error. For a mixed ADD it can append
just the missing clauses when the already-present columns form a verified
prefix; it refuses a gap rather than change column order. JSON log lines
identify the migration, statement number, action, and committed receipt
without printing raw SQL.

This is not a schema diff or generic replay guarantee. Other SQL packets
(including unsupported CREATE/ALTER forms, destructive DDL, and DML) retain
their original MySQL behavior. MySQL DDL is not rolled back; if the runner
stops, inspect the state and plan recovery before making manual changes. Do
not stamp a receipt to bypass a mismatch. Fresh Helm snapshot provisioning and
the local runner's interruption refusal are unchanged.

The self-hosted job runs schema repairs and attempts permission reconciliation
on fresh installs as well as upgrades. Reconciliation fills missing default
Member and Admin permission rows and is idempotent. Bootstrap logs a
reconciliation failure and continues. If it reports one, correct the cause and
rerun `pnpm --dir ee/packages/den-db db:reconcile-permissions` with the same
database configuration from a source checkout. The local migration runner
handles schema and receipts only.

## Development commands

- Generate SQL after a schema edit with `pnpm --dir ee/packages/den-db db:generate`. This normalizes only files created by that invocation: it guards table creation, inlines indexes on new tables when safe, and combines consecutive independent column adds to the same table. It does not edit existing SQL or rewrite statements at runtime.
- Run `pnpm --dir ee/packages/den-db migrations:lint` to check SQL added since the merge base with `origin/dev`. To compare directly against a fetched commit instead, set `DEN_DB_MIGRATION_BASE` to its SHA or ref. Append new journal entries with consecutive indexes and strictly increasing timestamps so upgrades apply every new migration.
- Hygiene linting targets standard Drizzle statement packets, not hand-written SQL with schema-qualified table names. If normalization leaves a standalone index on a new table, review the dependencies and restructure the SQL manually. `CREATE TABLE IF NOT EXISTS` does not detect schema drift on pre-existing tables. These checks reduce partial-apply windows; they do not make a migration fully retryable.
- Prefer a new migration over editing a committed one. For a schema-equivalent correction to committed SQL, keep the original journal tag, index and timestamp, and register the prior SQL body's SHA-256 under that timestamp in `scripts/superseded-migrations.ts`. This preserves compatibility with recorded Helm and local upgrade receipts; it does not repair a partially applied schema.
- Apply the guarded local upgrade directly with `pnpm --dir ee/packages/den-db db:migrate:local` and a loopback `DATABASE_URL`.
- Use `pnpm --dir ee/packages/den-db db:push` only on a disposable development database. Direct schema pushes do not record the migration history used by upgrades.
- To run self-hosted bootstrap from a source checkout, build the workspace dependencies with `pnpm --filter '@openwork-ee/den-db^...' --if-present run build`, then run `pnpm --dir ee/packages/den-db db:bootstrap` against the intended database.

## Verify installs and upgrades locally

The [MySQL fixture](test/migration-preserved-tables.mysql.test.ts) uses Linux
MySQL 8.4 with case-sensitive table names (`lower_case_table_names=0`).
Set `OPENWORK_MIGRATION_TEST_MYSQL_URL` to a disposable loopback MySQL URL
whose database name begins with `exp_`. The fixture account needs permission
to create and drop temporary databases on that server. The test skips if the
variable is absent.

Run from the repository root with workspace dependencies installed.

```sh
pnpm --filter '@openwork-ee/den-db...' --if-present run build
pnpm --dir ee/packages/den-db exec node --conditions=development --import tsx --test test/migration-preserved-tables.mysql.test.ts
```

Historical replay preserves the legacy dashboard and access-grant tables.
A fresh install from the packaged snapshot omits both. The fixture checks
both fresh layouts. For upgrades it seeds a dashboard and its access grant
at migration 0147, runs the local and packaged upgrade paths on separate
databases, and checks the rows and ordered migration receipts again at restart.

The [resumable migration fixture](test/resumable-migrate.mysql.test.ts) uses the
same opt-in URL on a non-default port and native MySQL 8 with
`--default-time-zone=+00:00`. After building, run it with
`pnpm --dir ee/packages/den-db exec node --conditions=development --import tsx --test test/resumable-migrate.mysql.test.ts`.
It executes selected original journal packets without receipts, then tests the
packaged Helm bootstrap and Cloud command on disposable databases. This
simulates durable DDL without a receipt; it does not time a process kill or
exercise a live PlanetScale DDL window.

## Production 0097 upgrade preconditions

For an existing database with canonical 0097 still pending, use the compiled
`bootstrap.js` entrypoint above, not the Cloud `db:migrate` command. Bootstrap
runs ordinary predecessors through 0096 with the shared runner, then executes
the hash-pinned 0097 compatibility path, preserving the eight existing
`PRIMARY(id)` keys. It
verifies the affected source and target definitions and empty tables before
recording the original 0097 hash/timestamp. Shipped SQL and history are unchanged.

Before approving this upgrade, take and verify a restorable backup, and externally
stop and drain **all application/gateway writers, callbacks, cron jobs and competing
deploy jobs**. Keep them isolated until migration completion has been verified.
Only then acknowledge those operational actions for this migration process:

```bash
DEN_DB_0097_WRITERS_STOPPED=1 node /app/ee/packages/den-db/dist/scripts/bootstrap.js
```

Only the exact environment value `1` is accepted. **This acknowledgement does not
freeze or stop writers.** The advisory lock coordinates compatible migration
runners only. A visible-active-session check can reject competing work, but cannot
exclude sleeping connections, sessions hidden by privileges, or later arrivals.
External isolation remains required regardless of the check's result.

For Helm, the narrow boolean `migrations.writersStoppedFor0097` defaults to `false`.
After the external actions above, the reviewed deployment may set it temporarily:

```bash
helm upgrade openwork-ee ./packaging/helm/openwork-ee -f values.prod.yaml \
  --set migrations.writersStoppedFor0097=true
```

This emits only `DEN_DB_0097_WRITERS_STOPPED=1` in the migration Job, without
changing database, encryption or managed-secret settings. Helm retains supplied
values, so explicitly restore `migrations.writersStoppedFor0097=false` in subsequent
deployments and do not store a permanent acknowledgement in production values.
Old reused values with this field absent remain unacknowledged. Empty current
snapshot installs and already-receipted canonical 0097+ do not require the flag.

Pending compatibility also requires session `default_storage_engine=InnoDB`,
advisory-lock support, writable temporary storage for predecessor staging, and
verifiable direct global or exact database-wide `SELECT`, `SHOW VIEW`, `TRIGGER`
and `REFERENCES` grants. Role-only/table-level grants and partial revocations are
refused rather than treating incomplete metadata visibility as proof of absence.
Affected table/column collations must match the database defaults. The runner does
not change engine settings, PK requirements, grants, encryption or TLS.

History must be the exact canonical hash/timestamp prefix; the only exceptions
are released bodies listed in `scripts/superseded-migrations.ts`. Unknown, superseded,
unjournaled, nonempty intermediate or partial-0097 states require separately
reviewed recovery; bootstrap does not repair, replay partial DDL, or baseline them.
A failed or uncertain completion must be inspected before any restart. For callers
of the exported core function, pass the fifth argument
`{ writersStoppedFor0097: true }` only after the same external actions; its default
is unacknowledged and it never reads process environment itself.

## Local startup safety

`pnpm dev:web-local` runs guarded loopback-only migrations before application
services start. `db:migrate:local --check` reports the plan without writes and
permits active connections for inspection; apply requires them to be stopped.
An unjournaled 0096 schema may be repaired only when its remaining differences
are missing non-unique prefix indexes `account_account_id_provider_id`,
`oauth_access_token_token`, and/or `oauth_refresh_token_token`. Definitions are
checked against 0096 and the individual CREATE INDEX statements in 0046/0073.
Data guards run first; a durable interruption marker precedes index creation.
Exact schema reinspection must succeed before recording the 0096 baseline and
running 0097. This never replays 0073's email rewrite or baselines Gateway tables.
Any differently defined index, other unknown drift, or interruption marker stops
startup for deliberate recovery; do not clear the marker to force a retry.

Consolidated 0097 assumes the eight intermediate inference tables introduced in
the same PR are empty, as confirmed by the operator, so no backfills are needed.
The local runner pins the generated SQL hash and rejects nonempty sources before
writes. A verified 0095 baseline skips only its absent rollup lock, then checks
all eight sources after 0096. Old 0097/0098/0099 receipts or partial schemas require
explicit recovery, never automatic stamping. These local checks are not production
rollout approval; production uses the guarded bootstrap path and operational
preconditions above. See [0097 notes](drizzle/0097_gateway_access_matrix.md).

## Automated migrations (CI)

- `.github/workflows/quick-check.yml`: The Den quick check lints migrations and
  checks compatibility with prior receipts on relevant PRs and dev pushes with
  a base commit. It also tests the migration hygiene tooling.
- `.github/workflows/den-db-check.yml`: Run this manually to check schema and
  migration sync. It runs `db:generate` and fails if the schema changed without
  a committed migration.
- `.github/workflows/den-db-migrate.yml` — applies migrations to the
  production PlanetScale database when migration files land on `dev`
  (and via manual `workflow_dispatch`).

The migrate workflow reads these repository secrets (same names as the
local env vars — see `.env.example`):

| Secret | Value |
| --- | --- |
| `DATABASE_HOST` | PlanetScale host (e.g. `aws.connect.psdb.cloud`) |
| `DATABASE_USERNAME` | PlanetScale branch password username |
| `DATABASE_PASSWORD` | PlanetScale branch password |

### Read replicas

`createDenDb` always returns `db` wrapped in Drizzle's
[`withReplicas`](https://orm.drizzle.team/docs/read-replicas). Reads
(`select`, `selectDistinct`, `$count`, `with`, `query`) go to the replica;
writes, `execute` and transactions go to the primary.

Den API and the Gateway read optional `DATABASE_READ_USERNAME` and
`DATABASE_READ_PASSWORD`: replica credentials for the same host as the primary
(`DATABASE_HOST`, or the host in `DATABASE_URL`). Without both, the replica *is*
the primary, so self-hosted and single-credential deployments behave as before.

Replicas can lag the primary slightly. A read that must see a write made
moments earlier should use `db.$primary.select()...`; Better Auth's adapter is
pinned to `db.$primary` for this reason. Migration and maintenance scripts
don't pass replica credentials and always use the primary.

### One-time baseline

This is not a recovery path for pending or partial 0097. Do not use baselining to
bypass bootstrap's canonical history or schema checks.

A database previously managed with `db:push` has no `__drizzle_migrations`
table, so the first `db:migrate` would try to replay every migration.
Record the existing history once (marks migrations as applied without
executing them):

```bash
pnpm --dir ee/packages/den-db db:baseline           # dry run
pnpm --dir ee/packages/den-db db:baseline -- --yes  # record
```

Or run the `Den DB Migrate` workflow manually with `baseline: true`
(use `dry_run: true` first to see the plan).

### Migration policy

Migrations run **before** new code deploys, so they must be
expand/contract safe: additive columns are nullable or defaulted, no
renames or drops while old code still reads the schema, contract steps
ship as a later migration once no deployed code references the old shape.

## Notes

- The migration chain has no `0000` baseline (history starts at `0001`,
  which alters pre-existing tables), so empty production databases should use
  `db:bootstrap`. It applies the build-time current-schema SQL snapshot once,
  records the migration baseline, then runs pending migrations with Drizzle ORM.
  Use `db:push` only for development.
- `db:generate` is the default path for new migration files.
- `drizzle/meta/` must stay in sync with the SQL migration history so future generation stays incremental.
- Only repair `drizzle/meta/` manually when recovering broken Drizzle history.
