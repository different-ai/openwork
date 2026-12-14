# Save data in an artifact

- **Deployments:** OpenWork Cloud only
- **Author:** @benjaminshafii

## What people get

An intake form, tracker, approval queue, or checklist can keep its own rows in
OpenWork. Close it, reopen it, or publish a new revision: the saved rows are
still there. No connection is needed for data that belongs to the artifact.

![Two members' equipment requests in one saved list](shared-rows.png)

If the storage backend cannot be reached, the artifact reports that its data
is unavailable and hides write controls. It does not show an empty list.

## Add saved data to an artifact

Pass `storage: { collections: [...] }` to `prepare_app` and `create_app`. Each
collection names its fields, their types (text, number, boolean, or date), and
which ones are required. Text fields can have a fixed set of choices. The
`records` starter wires the first collection. On update, omit `storage` to
keep the declaration, or pass the replacement to add fields or collections.
Removing a field hides its values; it does not erase them.

- `storage_read` lists rows in a collection with optional filters, sort and
  paging. It can run when the artifact opens; no click is needed.
- `storage_write` adds, changes, or deletes one row. In the artifact UI, each
  write requires its own button click, one call per click.

In chat, `read_app_data` and `write_app_data` take the same arguments plus an
artifact ID. The agent can answer a question about the rows without opening the
artifact.

## Who can use the data

Existing artifact sharing decides who can use the artifact. Share its Plugin
with members or teams using the usual grants. Within that audience, each
collection sets row access:

| Setting | Who can see or change a row |
| --- | --- |
| `scope: "shared"`, `edit: "anyone"` (defaults) | Everyone who can use the artifact can see, change and remove its rows. |
| `scope: "shared"`, `edit: "creator"` | Everyone who can use the artifact can see its rows; only the member who added a row can change or remove it. |
| `scope: "personal"` | Only the member who added a row can see, change or remove it. |

OpenWork enforces row access and field validation, not the artifact's code.
Public artifacts cannot use storage. There are no anonymous writes.

## Limits and lifecycle

The default caps are 10,000 rows across all collections and 20 MiB of saved
values per artifact. Set `DEN_ARTIFACT_STORAGE_MAX_ROWS` and
`DEN_ARTIFACT_STORAGE_MAX_BYTES` to override them. Both are checked inside the
write's own transaction, so a write that would pass a cap never commits, even
when several people write at once; it fails with `storage_full`. Removing rows
frees room at once. One row holds at most 16 KB.

Organization admins can export the artifact's database as SQLite or export
one collection as CSV, from the artifact's row on its Plugin page in Den. An
export includes every member's personal rows: the data is the organization's.

Deleting the artifact or its organization deletes the saved data. Den first
marks the artifact's registry row as deleted, then asks the backend, and drops
the row only when the backend has confirmed. While a row is marked, the
artifact reads as empty and takes no writes. A removal the backend could not
finish is retried every ten minutes and on the next deletion, and a write that
lands during a removal is undone. Archiving an artifact keeps its data.

## Where data lives

Den uses one SQLite database per artifact behind a storage-backend interface.
The `mcp_app_storage` registry records which artifacts have a database and
pins each one to its host. Hosted first saves use workerd. Configure
`DEN_ARTIFACT_STORAGE_BACKEND=workerd`, `DEN_ARTIFACT_STORAGE_WORKERD_URL`
and `DEN_ARTIFACT_STORAGE_WORKERD_TOKEN` on Den. Development can use
`DEN_ARTIFACT_STORAGE_BACKEND=local` with `OPENWORK_DEV_MODE=1`.

Watch `artifact_storage_backend_unavailable` for an unavailable backend and
`mcp_app_storage_failed` for storage operations that fail unexpectedly.

### Self-hosted installs

Self-hosted installations do not expose artifact storage tools or admin
exports. Artifacts without saved data still build, open, and delete normally.
The Den image does not contain the Worker and the Helm chart has no storage
backend setting. The self-hosted API test verifies this boundary.

## Try it

1. In OpenWork Cloud, ask an agent to build a shared request tracker that
   keeps its own rows. Add a request, change its status, and reopen the
   artifact. The request should still show its updated status.
2. Share the artifact with another member and check the collection's access
   rules. Ask in chat how many requests are open without opening the artifact.
3. As an organization admin, export the rows from the artifact's Plugin page.

## Hosted storage

The [artifact Worker](../../../ee/apps/artifact-storage-cell/README.md) stores one database per artifact. The [operations guide](../../../ee/apps/artifact-storage-cell/OPERATIONS.md) covers publishing to workerd, verifying both serving nodes, and retiring a previous celld artifact fleet.

## Known limitation

- A write whose answer is lost on the way back from the backend may have been
  saved; trying again then adds a second row. There is no request id yet.
- An export taken while people are writing is not a single snapshot.
- Changing a celld URL to a different fleet is not detected; the registry pins
  the backend kind, not its address.
- On the page a browser opens for an artifact, a saved-data write needs a
  recent click in the page and only one runs at a time, but the click is not
  tied to that exact write. Other changing tools on that page are not
  click-gated at all; that predates this feature.
