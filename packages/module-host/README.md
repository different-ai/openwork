# Running an operation service

The [Workbench examples](../../examples/modules/workbench/README.md) run on this small Node service. The same operation can be called by a worker, browser or terminal. The service owns the permissions, persistent state and connections. A client has one short-lived grant. It can discover the public operations it may call.

Use Node 24.24 and install the workspace dependencies. This package is private to the repo. Start here for a minimal, trusted example with no network listeners.

```js
import { createHost, operation, z } from "./packages/module-host/index.mjs"

const host = createHost()
const action = "visits.count@1"
const org = "demo"
const actor = "staff"
const app = "counter"
const allowed = [action]
const count = operation(action, "Read a counter", z.strictObject({}), ctx =>
  ctx.get("values", "one")?.value ?? 0, { visibility: "external" })
const remove = host.register({ id: "visits", operations: [count] })
host.configure(org, { permitted: allowed })
host.account(org, actor, { member: actor, kind: "person", allowed })
host.install(org, app, { allowed })
const grant = host.issue({ org, app, actor, actions: allowed })
console.log(await host.invoke(grant, action, {}))
host.revoke(grant)
remove()
host.close()
```

## Contracts

- `operation(name, title, schema, handler, options)` requires a closed object input and a versioned name. A package can register only names within its own namespace. Keep breaking changes on a new version. `visibility` defaults to `internal`. External operations appear at `GET /v1/actions` and accept `POST /v1/call` with JSON fields `action`, `input` and `request`.
- `listen(host, {port, assets})` listens on the IPv4 loopback interface. It checks the HTTP host and origin. The static asset map is for public shells and sample media. Return protected content only from authorized operations. Never put secrets or protected assets in the static map.
- `connect(origin, credential)` in [client.mjs](client.mjs) has no Node imports. Call `discover()`, `call(action, input, {request, signal})`, `follow(action, input, onPage, onError, {cursor, interval})` or `close()`. Follow polls from the last accepted cursor. Keep that cursor for reconnection. Clear sensitive local state on sign-out or lost access.
- A `read` runs synchronously. A `write` runs synchronously inside a SQLite transaction with an idempotency receipt. Use `ctx.put(collection, key, expectedRevision, value, detail)` and start at revision zero for a new item. Stale writes fail with HTTP 409. `get`, `list` and `history` are scoped to the organization and package. List by the last key and history by the last cursor. The package checks access to individual records.
- A `provider` operation may await a remote service. Use `ctx.atomic(tx => ...)` for each local transaction and `ctx.invoke(binding, payload)` to use an operator-installed service. A provider never receives the installation API. Authorization runs again at those boundaries and on return. A revocation cannot undo a remote effect already accepted. Route reconciliation to the original provider with its original operation ID.
- Use a stable `request` for retries of one logical effect. The receipt key includes organization, actor, app, action and request. A changed payload with the same key conflicts. A provider can see duplicate transmissions before a receipt exists. It must reserve work, deduplicate and confirm the outcome itself. Use `cache: false` for fresh reads of mutable services, sensitive ephemeral results or short-lived tickets. Put record checks in `authorize` so they run on replay too.
- `host.bind(org, packageId, name, handler)` selects an implementation outside the request. A deployment can provide an in-process driver or a client of a separately operated service. Den modules, local device services and this example host have distinct grants. The browser never needs a provider key.

## Trust and operations

Configure `permitted` for the maximum set of operations and `defaults` for new installations. The installation, account, active member and organization must all allow a request. A service or agent has a separate actor ID and a responsible human member. Issuing a grant can narrow scopes, set an expiry, or bind one exact `{ action, input, request }`. Disabling a member or installation retires outstanding grants. Temporary hours use UTC and a half-open interval within one day.

An administrator can call `propose` and `review` with distinct, authenticated people. The pending revision and base installation must match. Treat registration, configuration, account setup, issue, installation and binding as trusted administrative code. The HTTP listener exposes none of them.

An operation can require a named policy. The deployment can also require policies by operation. Every required rule must return true, including on retries. A missing rule denies the request. `drainAudit(deliver)` sends a durable outbox. A destination persists each event ID once and acknowledges it by returning the ID. Redelivery after a lost acknowledgement uses the same ID. Events omit payloads. Denied requests from valid grants are recorded. Unauthenticated traffic needs separate listener monitoring.

This is a single-service reference implementation with trusted packages in one Node process. It does not isolate arbitrary JavaScript, set CPU quotas, provide identity verification, run a public reverse proxy, synchronize with Den or replicate SQLite. Give each deployment a private data directory and an appropriate retention plan for resources, receipts, intents and audit events. Keep customer-facing services behind their own authentication, limits and transport protections. Calls that bypass a binding also bypass its metering and policy.

## Tests

```sh
node --test packages/module-host/test/*.test.mjs
```

The suite covers exact review revisions, revoked grants, after-hours checks, unavailable rules, hidden operations, concurrent replacement, denied calls and audit recovery after restart.
