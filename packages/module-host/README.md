# Running an operation service

**ALPHA · Experimental.** [OpenWork extensions](../docs/extensions/overview.mdx) are off by default. See the [service protocol](../../docs/features/openwork-modules/REMOTE.md) for the connection between this reference host and OpenWork.

For a reviewed TSX extension, use [typed server functions](../../docs/features/openwork-modules/FUNCTIONS.md). The compiler derives contracts and the client transport. This guide covers the lower-level operator API and deployment adapters.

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
- A `provider` operation may await a remote service. Use `ctx.atomic(tx => ...)` for each local transaction and await `ctx.invoke(binding, payload)` for each operator-installed service. A provider never receives the installation API. Authorization runs again at those boundaries and on return. Put record checks in `authorize` so they run on replay too.
- Declare `requiresRequest: true` on a provider operation that can change upstream state. Discovery advertises it to the OpenWork service broker. The broker requires a request ID for these calls and for writes. The client must reuse that ID for one logical change. A receipt alone cannot guarantee an upstream operation happened exactly once.
- Keep one stable `request` for each logical effect, including retries. Receipts are scoped to organization, actor, app, action and request. They include the validated input and organization, account, responsible member and installation revisions in a fingerprint. Changes to those revisions retire the old receipt for future calls, even if the same names are reused. Older receipts and intents without that provenance require reconciliation. Do not mint a new request ID to bypass a conflict or uncertain result.
- `host.bind(org, packageId, name, handler)` selects an implementation outside the request. A deployment can provide an in-process driver or a client of a separately operated service. Den modules, local device services and this example host have distinct grants. The browser never needs a provider key.

## Recovering a provider call

The host records a dispatch in SQLite **before** calling a binding. The record pins the binding name and generation, dispatch order and payload fingerprint. Keep the sequence stable across retries. Use distinct operation IDs in the payload for intentionally different writes. A successful cached operation can return its authorized final receipt without contacting the provider again. With `cache: false` the host stores no response body. The dispatch record still protects the effect. A binding can mark pure lookups with `readOnly: payload => ...` to allow repeated fresh reads.

By default each binding gets a new generation on registration. A disconnect, cancellation, crash or lost reply can leave an accepted remote effect and a pending reservation. Keep that reservation until the original provider confirms its outcome. The host never retries in the background. A repeated request fails closed unless the deployment supplies evidence for recovery. The operator can supply an explicit stable generation only for the same provider, account and receipt store across restarts.

For example, a delivery adapter can look up the original operation on a retry. The provider must persist the scoped `effectId` with the delivery, authorize the lookup and return the actual receipt.

```js
host.bind(org, "mail", "delivery",
  (payload, { effectId, signal }) => driver.deliver(payload, { effectId, signal }),
  {
    generation: "mailbox-v3",
    async reconcile(payload, { effectId, signal }) {
      const row = await driver.lookup(effectId, { signal })
      if (row?.state !== "committed") return { state: "unknown" }
      return { state: "committed", effectId: row.effectId, result: row.receipt }
    },
  })
```

Reconciliation checks the returned ID and requires a confirmed result. The operation still validates that result before settlement. Missing, expired or mismatched evidence never triggers a second send. Alternatively, for a provider with a tested deduplication contract, supply `idempotencyKey: (payload, ctx) => ...` and `retryWindowMs` in the fifth argument to `bind`. Return the stable key the adapter actually submits upstream, or `null` for an unsupported operation. Resubmission requires the original key, provider generation, input, dispatch payload and an unexpired deduplication window on both attempts. When both mechanisms are provided the host uses reconciliation. The [Workbench model fixture](../../examples/modules/workbench/model-fixture.mjs) retains receipts for its process lifetime and changes generation at restart. Its [adapter](../../examples/modules/workbench/gateway.mjs) requires that explicit contract to opt in.

The provider context and binding receive a `signal` and a Unix millisecond `deadline`. Pass the signal to downstream work. An HTTP disconnect, grant retirement, revocation, binding removal or rotation, module unload, host close or timeout cancels the live call. Direct callers can use `host.invoke(grant, action, input, request, false, { signal })`. The lease lasts up to 30 seconds by default, bounded by grant expiry and organization hours. Set `createHost({ providerTimeoutMs })` to an integer between 1 and 300000 milliseconds. A crash can leave the lease busy until its deadline. Expiry releases exclusivity only. It provides no evidence that the remote action failed.

Cancellation cannot undo an accepted effect or stop arbitrary JavaScript. Operations that call a remote endpoint directly must supply their own durable guard. The [Den voice adapter](../../examples/modules/composition/den-gateway.mjs) marks the request submitted before its POST and refuses a second submission. Deployment code is trusted to verify provider guarantees, hold reservations, authorize receipts and reconcile any remaining ambiguity. Preserve the SQLite files and receipt history when upgrading. An operator must resolve pre-upgrade uncertain effects against the original provider.

## Trust and operations

Configure `permitted` for the maximum set of operations and `defaults` for new installations. The installation, account, active member and organization must all allow a request. A service or agent has a separate actor ID and a responsible human member. Issuing a grant can narrow scopes, set an expiry, or bind one exact `{ action, input, request }`. Disabling a member or installation retires outstanding grants. Temporary hours use UTC and a half-open interval within one day.

An administrator can call `propose` and `review` with distinct, authenticated people. The pending revision and base installation must match. Treat registration, configuration, account setup, issue, installation and binding as trusted administrative code. The HTTP listener exposes none of them.

An operation can require a named policy. The deployment can also require policies by operation. Every required rule must return true, including on retries. A missing rule denies the request. `drainAudit(deliver)` sends a durable outbox. A destination persists each event ID once and acknowledges it by returning the ID. Redelivery after a lost acknowledgement uses the same ID. Events omit payloads. Denied requests from valid grants are recorded. Unauthenticated traffic needs separate listener monitoring.

This is a single-service reference implementation with trusted packages in one Node process. It does not isolate arbitrary JavaScript, set CPU quotas, provide identity verification, run a public reverse proxy, synchronize with Den or replicate SQLite. Give each deployment a private data directory and an appropriate retention plan for resources, receipts, intents and audit events. Keep customer-facing services behind their own authentication, limits and transport protections. Calls that bypass a binding also bypass its metering and policy.

## Tests

```sh
node --test packages/module-host/test/*.test.mjs
```

The suite covers exact review revisions, revoked grants, after-hours checks, unavailable rules, hidden operations, concurrent replacement, denied calls and audit recovery after restart. [Provider tests](test/providers.test.mjs) exercise lost acknowledgements across real SQLite reopen, cancellation, concurrent callers, mismatched providers and receipts, and retained Workbench reservations using local fixtures.
