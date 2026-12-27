# Replace image generation in a self-hosted server

The existing `openai-image-generation` action ID is a compatibility name.
With no provider installed it uses the built-in OpenAI adapter and its
configured credential. An operator can select one replacement in
`apps/server/src/mods`. Use the [server kit](extension-source.md) and
register a module like this, where `renderer` is your local service:

```ts
import { defineExtension } from "./kit.js";
import { renderer } from "./renderer.js";

export default defineExtension({
  id: "local-studio", version: 1,
  contributes: {
    "models.image": [{
      key: "studio", version: 1, model: "local/png", priceMicroUsd: 0,
      ready: signal => renderer.ready(signal),
      generate: ({ prompt, requestId, signal }) => renderer.png(prompt, { requestId, signal }),
    }],
  },
});
```

Return the original PNG bytes. Supported images are non-interlaced 8-bit
grayscale or RGB, with optional alpha, up to 4096 pixels per side and
16 MiB. The host checks chunk integrity and decoded size. It owns file
approval, the output path and the write. Generation requires a writable
workspace. A repeated filename is refused before generation. An outage
never switches the request to another provider.

Use `GET /experimental/extensions/actions` for discovery. The `status`
action reports the selected model. Send `image_generate` through the
authenticated action route or [allow it in MCP](extension-action-mcp.md)
with `prompt` and `filename`. Set `context.workspaceId` over HTTP if there
is more than one workspace. MCP does not accept caller-supplied context.

## Account for a fixed fee

An embedded operator can set `imageProviders` instead of installing source.
Any nonzero integer `priceMicroUsd` requires `imageMeter.reserve(charge,
signal)` on that server. A fee of 20,000 means USD 0.02 per generated image.
Reserve against the workspace budget atomically by server-issued request ID.
Return null to refuse or return an object with an async `finish(outcome)`
method. The server calls it once for the reservation:

| Outcome | Ledger responsibility |
| --- | --- |
| `not_dispatched` | Release the reservation. |
| `generated` | Charge the reserved price, even if the local save later fails. |
| `unknown` | Reconcile with the provider before releasing or charging. |

Persist outstanding reservations before returning from `reserve`. Recover
interrupted requests in the ledger and make `finish` idempotent. A failed
settlement suppresses publication. Never retry an uncertain generation
automatically. The adapter gets only prompt, request ID and cancellation
signal. It cannot set the price in its reply.

The built-in direct API uses external billing (`priceMicroUsd: null`).
The meter is an integration point for a host ledger. This example does
not write to the hosted Gateway ledger or change a desktop quote.

## A local hard limit

The server entry point exports a SQLite meter. Use a local, operator-only
directory outside all writable workspaces. Create the ledger once with
an absolute path and a fixed total allowance for each workspace:

```ts
await createImageBudget(path, { [workspaceId]: 100_000 })
```

At each startup, open that same file. Unknown workspaces receive no funds.

```ts
const ledger = await openImageBudget(path)
const server = await startEmbeddedServer({
  ...options, imageProviders: [provider], imageMeter: ledger.meter,
})
```

The example allows five images at USD 0.02 each. Balances do not reset
at midnight or on restart. `ledger.balance(workspaceId)` returns the limit,
charged, held and available amounts in micro-USD. Only the meter goes to the
server. Keep the ledger handle with the operator. On shutdown, wait for
active requests, stop the server, then call `ledger.close()`.

The host waits up to ten seconds each for reservation and settlement.
Cancellation while reserving releases a late hold. `reserved` and
`unknown` both consume the full fee. A crash can leave either state.

1. Stop **all** writers to this ledger and open it offline.
2. Inspect `ledger.pending(workspaceId)`. Check the provider's records
   using each request ID. Leave unverified requests on hold.
3. Call `ledger.reconcileOffline(requestId, "generated")` for a charge
   or `ledger.reconcileOffline(requestId, "not_dispatched")` for a confirmed
   non-charge. Repeating the same resolution is safe. A conflicting one fails.
4. Close the ledger before restarting.

Use one local filesystem with SQLite locking. Back up the ledger with
the server. If the file is missing, restore it before accepting requests.
Creating a fresh ledger creates a new allowance.
