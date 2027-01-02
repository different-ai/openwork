# Live workspace rooms

A room tells open extension pages that a workspace changed, so they read it from Den at once instead of asking again and again. It is off until `OPENWORK_WORKSPACE_ROOM_URL` and `OPENWORK_WORKSPACE_ROOM_KEY` are set. Without them, every page keeps the existing authorized read and wait.

Den owns the data and every access decision. A room holds open connections, one-use challenges and opaque activity. It never receives records, names or session tokens, and it accepts no workspace writes.

1. A signed-in read asks for a subscription. Den returns a short-lived signed grant for that person, workspace and release.
2. The page connects to the room with the grant.
3. A committed change adds a notice in the same transaction. Den sends it to the room, which asks each page to check.
4. Each page reads from Den again with the challenge. Den checks access and returns the changed records with a signed acknowledgement.

Undelivered notices stay in `extension_workspace_notice` and are retried, including after a restart or by another Den process.

## Run locally

Use the repository's Node and pnpm versions and a migrated local database.

```sh
export OPENWORK_WORKSPACE_ROOM_URL=http://127.0.0.1:8799
export OPENWORK_WORKSPACE_ROOM_KEY="$(openssl rand -hex 32)"
PORT=8799 node ee/apps/den-api/realtime/local.mjs &
pnpm dev:den:api
```

`local.mjs` bundles `worker.ts` and runs it on the workerd binary installed for the headless runner. Set `WORKERD_BIN` to use another one. Stop the background process and discard the key when you finish.

## Test

Run these from `ee/apps/den-api`. The first command needs no database. The API tests need local MySQL.

```sh
node --conditions=development --import tsx --test realtime/admission.test.ts realtime/worker.test.ts realtime/serve.test.ts test/workspace-socket.test.ts
node --conditions=development --import tsx --test test/api/extension-realtime.api.test.ts test/api/extension-wakes.api.test.ts test/api/extension-room-recovery.api.test.ts
```

To typecheck the worker, run these from `ee/apps/den-api/realtime`.

```sh
../../headless-runner/node_modules/.bin/wrangler types
../node_modules/.bin/tsc --noEmit -p tsconfig.json
```

## Host it

`serve.mjs` runs the room as a service. It needs `OPENWORK_WORKSPACE_ROOM_KEY`, `PORT` and a workerd binary on `PATH` or in `WORKERD_BIN`. `GET /health` answers without a key. [`render.yaml`](render.yaml) describes a small public Render web service. Deploys are started by hand.

- Run one instance. Render sends each new connection to a random instance, and two instances would not share rooms.
- The service keeps nothing on disk that matters. A restart closes every page's connection. Pages go back to ordinary reads, reconnect and catch up.
- Render keeps the old instance for about two minutes after a deploy goes live. A page still connected to it can miss changes until it stops. The page then reconnects within a few seconds and catches up, so deploy when few people are working.
- On the 512 MB plan, 1,000 open pages used about 240 MB and 4,000 used about 490 MB. Move to a 2 GB plan before 2,000 pages are open at once.

## Operate

- Give every Den process, including workers, the same address and key. All requests for an installation must reach the same Durable Object namespace.
- Outside loopback the address must use HTTPS. Proxies must allow WebSocket upgrades and keep the `Sec-WebSocket-Protocol` header.
- Keep `Authorization`, cookies, `Sec-WebSocket-Protocol` and frames out of logs.
- `openwork.den.workspace.sync` counts snapshots, patches, fallbacks, and published and failed notices. A growing notice table means the room cannot be reached.
- To turn rooms off, remove both variables from every Den process. Open pages return to the ordinary read and wait. Keep the migration.
