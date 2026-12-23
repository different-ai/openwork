# The runner on workerd

Den and Workbot call the same private workerd service with their existing runner token. The router and the
`HeadlessCell` class run together. The script, class and cell names are persistent identity. Changing any of
them disconnects existing conversations from their data.

Workbot sends the authenticated owner header for access to shared memory and individual chat cells. Slack and
automations address session cells directly. Owner-to-session routing within this namespace keeps legacy chat IDs
working. A non-active historical handoff receipt prevents opening a frozen source copy.

## Session cells: each Workbot chat in its own cell

Workbot connected to a current Den gives each new chat an id `hs_c_<32 hex>` and `memoryScope: "owner"`, and asks
the runner once per person to split their owner cell (`POST /v1/owner/split`). The owner cell keeps only the chat list,
the shared memory and forwarding rows, so each cell stays small however many chats a person has.

```text
                      ┌─ "owner:wb:<person>"  directory of chats in session cells, shared memory (owner_memory),
Workbot + owner ─ router                      legacy chats not yet split, forwarding rows for split ones
                      ├─ "session:hs_c_…"     one chat: its turns, tasks, files, live events; owner stored at creation
                      └─ "session:hs_wb_…"    a legacy chat after the split (same id), reached through the owner cell
```

- **Placement** (`src/worker/index.ts`): with the owner header, an id matching `^hs_c_[a-f0-9]{32}$` goes to
  `session:<id>`; any other id and every owner-level route (`GET /v1/sessions?owner=`, `POST /v1/owner/split`) go to
  the owner cell as before. Without an owner, an `hs_c_` id or `/v1/owner/*` answers `400 owner_required`.
- **A session cell checks its owner.** The request that creates the chat (`PUT`) stores the router-supplied owner in
  the cell (`cells_meta`); every later request must carry the same owner header, else `404 unknown_session` (another
  owner) or `400 owner_required` (none). The owner stays after a delete, so nobody else can take the id over. A moved
  legacy chat's cell has its owner stored by the split, and answers owner-less requests `404`.
- **Directory.** A session cell keeps its line in the owner cell (`title, ref, created_at, updated_at, has_turns,
  deleted`, versioned) with a call to the owner cell's `/internal/owner-directory`: synchronously when the chat is
  created or deleted, otherwise from a durable outbox (`directory_outbox`, background job `owner-directory`: retried
  immediately, then 30 s, 2 min, 10 min, hourly; reported after 5 failures in a row). A newer version always wins;
  a deleted chat leaves a tombstone. `GET /v1/sessions?owner=` merges legacy chats and directory rows, newest first,
  in the same shape as before; like legacy chats, only chats with a message are listed.
- **Shared memory.** `memoryScope: "owner"` (strict enum; needs an owner) puts the chat's `memory/` in the owner's
  memory (`owner_memory`), shared by all their chats. A session cell reads it from the owner cell
  (`/internal/memory`) once per run of a turn (again when a restart continues it), when it builds the system prompt, and writes through
  on each file tool call; the files API shows it too. If the owner cell doesn't answer (3 tries), the turn fails
  `memory_unavailable` (resend it) or, in step mode, the step runs again in 15 s; a file tool returns an error. The first
  time an owner's memory is used, the memory their legacy chats share becomes it (the chat most others name in
  `memoryOf`, Workbot's main chat, else the oldest chat with memory files): its files move to `owner_memory` and the
  chats sharing it switch to `memoryScope: "owner"`, in one transaction. A later `memoryOf` naming such a chat (Workbot
  with the flag off) means the owner's memory. `memoryOf` is unchanged for everything else, and on the Node host
  `memoryScope: "owner"` uses the same tables locally. The owner cell answers memory calls only from a session cell
  of a chat in its directory (not deleted) or moved out of it (a forwarding row); any other cell gets `404`. A chat
  whose directory entry is still in its outbox sends it on that `404` and asks once more.
- **Exports carry the owner's memory.** `GET /v1/sessions/:id/export` of a chat on the owner's memory includes
  `owner_memory` (each file with its `updated_at`); a Node import merges it into that owner's memory there, where
  Node's own memory access reads it: a file is written unless the owner already has a version at least as new, and
  nothing is deleted, so importing several of one person's chats keeps the newest of each file. Exports of other chats
  are unchanged.
- **Per chat, inside its cell:** live events (SSE and the hibernatable WebSocket), Stop, background tasks and reports,
  step mode, self-resume and sealing all run in the session cell, from its own alarm.
- **Delete** removes everything the session cell holds (the storage interface's delete) and its directory line.
- **Cell-to-cell calls** (`/internal/*`) carry the calling cell's name and an HMAC of both names keyed by the service
  token, and are answered only when both check out. The router answers every `/internal/*` path `404` and strips the
  call headers from public requests, so no caller reaches them.

### Splitting an owner cell

`POST /v1/owner/split` (owner header; idempotent) answers `{ split: "started" | "running" | "done" | "not_needed" }`
and starts the `owner-split` background job in the owner cell, which moves one legacy chat per alarm, most recently
used first:

1. Moves the shared memory to the owner's memory (above), if not done yet.
2. Skips a busy chat (a turn queued or running, a step scheduled, or a turn waiting to self-resume) and tries it again
   a minute later.
3. Copies every row of the chat to `session:<same id>` through `/internal/import/*`, in batches of about 2 MiB:
   `sessions` (with its Den index capability, index version and hot byte count) and every table keyed by
   `session_id` (turns with their resume grants, messages, files, saved files, step state, the segment manifest, the
   large-body map, `seal_state`), all but the pending Den index update (`index_outbox`, see 5). Then it commits there:
   the session cell checks a SHA-256 over the conversation's content and state equals the owner cell's, or throws the
   copy away. The fingerprint leaves out the storage engine's bookkeeping, which background work changes without
   changing the conversation: `sessions.hot_bytes`, `index_version`, `index_capability`, `seal_state`, the index outbox,
   pending object deletions and the directory outbox. Objects in the bucket (kept files, segments, large bodies) keep
   their keys (`sessions/<id>/…`) and are not copied: the session cell reads them where they are.
4. Then, synchronously, only if the chat is still not busy and its fingerprint unchanged: in one transaction, a
   forwarding row, its directory line and a handoff record go in, and the chat's rows (its `index_outbox` row too) and
   its pending object deletions (`storage_deletions` under `sessions/<id>/`) leave the owner cell (rows only, never
   objects). Otherwise the copy is thrown away and the chat is tried again. Live readers of the chat on the owner cell
   are ended (sockets close with 1012, SSE streams end) so they reconnect through the forward.
5. The handoff (`/internal/import/handoff`, retried with backoff until taken; the split is not `done` before): the
   owner cell's bookkeeping as it was at the move, read in that same transaction. The session cell raises the chat's
   index version to at least the owner cell's, keeps the newest capability, queues the pending object deletions
   (evaluated against its own references, so referenced objects stay), counts the hot bytes again and queues a fresh
   Den index snapshot numbered above everything the owner cell sent. From the commit until the handoff the session
   cell sends nothing to the Den index (`index_hold`), so no update from it is ever numbered below one the owner cell
   already sent. The chat keeps reporting under the same session id.
6. A crash at any point resumes from the alarm: either the chat is still in the owner cell (copied again, or finished
   from a copy the session cell confirmed with the same fingerprint) or it is forwarded. A session cell never
   overwrites a chat that lives there (`409 session_exists`; the owner cell reports `owner_split_blocked` and waits a
   day).

Forwarding keeps legacy ids working: the owner cell sends every request for a moved chat to its cell, WebSocket upgrades
included (the session cell's socket answer is passed back through the owner cell), and Workbot's usual `PUT` with
`memoryOf` keeps the chat on the owner's memory. An older router that sends an `hs_c_` id to the owner cell is forwarded
the same way. The public import route stays `405`; on the Node host `POST /v1/owner/split` answers
`{ split: "not_needed" }` and `hs_c_` ids are ordinary ids.

Session cells are generally available. Deploy a runner supporting session cells before GA Den. New chats use
`hs_c_` ids; existing chats retain their ids and move only through the lossless split with forwarding.
Workbot connected to older Dens still honors their optional `sessionCells` field (missing means false).

**Rollback rule: never roll back to a runner from before session cells.** It can't serve `hs_c_` chats or moved legacy
chats (an older owner cell has no forwarding rows and ignores owner memory), and it pages only the hot part of sealed
chats. If something goes wrong, roll forward with a fix. `HEADLESS_SEGMENTS=off` can prevent new seals and large bodies;
it is storage configuration, not a session-cell rollout switch. Already moved or sealed data stays readable.

## Deploying the runner

`.github/workflows/workerd-runner-deploy.yml` builds the runner after a relevant push to dev. It checks both
mixed-version directions and a stored session on the pinned binary. The smoke test runs a real turn against an
isolated prefix before the workflow publishes the same bundle and rolls the private service. Verify a live Render
deploy and two distinct fresh, non-draining leases. Scheduled monitoring checks peer leases and per-node memory.

Use `render-workerd.yaml` for the service settings. Both callers use the private endpoint on port 8080.
The protected environment, runner JSON secret and shared bucket retain their historical names. There is no
second runner endpoint, migration credential or placement switch. A rollback must also use direct routing.

## Backups and restore

The daily snapshot includes the workerd namespaces, saved files under `sessions/` and the frozen historical
prefixes. The backup workflow stores counts in `_snapshot.json`. Check completion and retention before relying
on a snapshot. Copies of a running fleet are consistent per object and can span multiple write generations.

Restore to an isolated bucket first. Keep the runner, saved files and any referenced segments together.
Use the same script and class names. Isolate the restored service from outbound callbacks, credentials and
schedulers while checking cell reads and pending alarms. Quiesce writers before a production recovery.
Reconcile newer writes and outstanding jobs before re-enabling callbacks or alarms. Keep the original data
until the restored state is verified. Artifact storage and chat have independent namespaces.

[Historical recovery notes](./LEGACY-CELL-RECOVERY.md) describe the old storage layout. Use the last
dual-host revision from version control if an old snapshot needs conversion. Never start an old live writer
against a restored namespace.

## The durable engine in a cell

A cell serves agent chats that ask for the [durable engine](./README.md#durable-engine-optional). The single-file
bundle includes the engine. It is about 9.22 MB (3.43 MB gzipped), compared with 8.22 MB (3.21 MB gzipped) before the
engine was added. The cell only evaluates it and starts its storage queue when it has durable work. Until then it
uses the original alarm policy and waits only for the default runner.

- **Storage.** Pi Durable's tables live in the cell's own database, next to the runner's, under a prefix per
  session: `pi_<hex of the session id>_`. They are opened with Pi's stock Durable Object adapter. workerd and Wrangler accept every statement it issues: it keeps its schema version in a table and uses the storage
  transaction API, never `PRAGMA user_version` or SQL `BEGIN`. Deleting the session drops exactly its tables and
  indexes in one transaction; the cell's owner claim and directory rows stay, as for any chat.
- **Alarms.** Once the cell has loaded Pi, it keeps a heartbeat alarm 10 seconds out while a durable turn can run.
  A cell that dies mid-turn
  wakes on another node, gets fresh credentials from the turn's resume grant and continues with no request. A Pi
  sleep with a deadline (a retry backoff) sets the alarm to that time. An idle session asks for no alarm, and the
  alarm is cleared when nothing is due, so the cell can leave memory
  ([What keeps a cell in memory](#what-keeps-a-cell-in-memory)).
- **A failed Pi storage transaction resets the cell** (`ctx.abort`). It then starts again from what the database
  holds, writes any transcript entries the read tables are missing, and resumes the turn like after a crash.
- **Why standing chats use separate cells.** The runner writes through `storage.sql` while Pi commits inside
  `storage.transaction`. A runner write that lands while a Pi transaction is open is rolled back with it if that
  transaction fails. The reset above repairs the session itself; a write for another conversation in the same
  owner cell that was already answered to its caller would be lost. Agent chats are sent without the owner header,
  so each has its own cell and no such neighbour.
- **Owner cells.** `POST /v1/owner/split` answers `409 owner_split_pi_session` and the split job waits while an owner
  cell holds a session on the engine: the split copies the runner's rows only and would leave the transcript behind.

Run `pnpm worker:e2e:pi:workerd` with the pinned `WORKERD_BIN` to check tool calls, crash recovery, deadlines,
failed storage transactions and per-session cleanup.
