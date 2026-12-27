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
