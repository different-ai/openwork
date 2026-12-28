# OpenWork Gateway

OpenWork Gateway routes native provider requests using server-held credentials.
Run `pnpm dev:den:gateway`, or build with `pnpm --filter @openwork-ee/gateway build`.
The app lives at `ee/apps/gateway`; `ee/apps/den-gateway` is a separate service.
OpenWork Models remains the name of the managed model catalog, not this gateway.

## Custom chat payloads

For a server that accepts JSON at the saved `/chat/completions` address
but speaks another format, add a `gateway.chatCodec` binding in `src/mods`.
Use a dedicated, priced `openwork-custom` model. The operator supplies
the organization ID, saved provider ID and exact upstream model ID:

```ts
import { defineExtension } from "./kit.js"
import { z } from "zod"

const reply = z.object({ answer: z.string(), read: z.number(), written: z.number() })
export default defineExtension({
  id: "local-chat", version: 1,
  contributes: {
    "gateway.chatCodec": [{
      version: 1, revision: "turns-1",
      organizationId: "<organization ID>",
      inferenceProviderId: "<saved provider ID>",
      modelId: "local-large",
      encode({ messages, max_tokens, max_completion_tokens, temperature }) {
        return {
          turns: messages.map(({ role, content }) => [role, content]),
          limit: max_completion_tokens ?? max_tokens, temperature,
        }
      },
      decode(data) {
        const { answer, read, written } = reply.parse(data)
        return { text: answer, inputTokens: read, outputTokens: written, finish: "stop" }
      },
    }],
  },
})
```

Enable the module in `src/mods/installed.ts` and restart the Gateway.
Only that selection changes. The host sets `model` and `stream: false`,
uses the saved address and credential, verifies the grant and checks usage.
The codec gets text messages, not headers or credentials. Both functions
are synchronous and trusted. Decode real provider counters, including
`costUsd` when the provider reports a fee. The log records the adapter
revision and uses the reported fee before estimating from token rates.

Use plain non-streaming chat. Other operations on this selection, tools,
media and unsupported options are refused. The upstream must return
HTTP 200 and transformable JSON up to 4 MiB. The Gateway does not replay
adapter requests or forward private upstream errors. Investigate incomplete
usage before retrying. Remove the binding and restart to restore the normal
OpenAI-compatible payload.

## Transcribe a short WAV clip

Use a dedicated `openwork-custom` model on a saved OpenAI-compatible
endpoint with a fixed charge per accepted clip. Grant that model only
to members who may send audio. The normal provider credential, usage
checks and egress restrictions apply. No transcription binding is active
by default.

```ts
import { defineExtension } from "./kit.js"

export default defineExtension({
  id: "short-audio", version: 1,
  contributes: {
    "gateway.transcription": [{
      version: 1, revision: "clips-1",
      organizationId: "<organization ID>",
      inferenceProviderId: "<saved provider ID>",
      modelId: "local-transcriber", priceMicroUsd: 20_000,
    }],
  },
})
```

Include the module in `src/mods/installed.ts` and restart the Gateway.
Send an authenticated JSON POST to
`/api/v1/providers/:inferenceProviderId/extensions/v1/audio/transcriptions`:

```json
{ "model": "local-transcriber", "language": "en", "wavBase64": "<base64 WAV>" }
```

Use the exact model ID. Language is optional, with two lowercase letters.
The JSON limit is 2 MiB. Use standard padded base64 for one mono PCM16
WAV with a 44-byte header, 16 kHz and at most 30 seconds. The Gateway
builds the multipart form for `/audio/transcriptions` at the saved base URL.
It returns only `{"text":"..."}` from a JSON reply up to 64 KiB.
The admission policy sees `operation: "transcription"` without the clip.

The binding dedicates this model to the new operation. Other invocations
on this model fail. Use a different selection for chat. The example fee
is USD 0.02 when the provider returns HTTP 200, including a malformed
reply or interrupted delivery. The request log records the revision and
fee. A delivered result includes `x-openwork-request-id`,
`x-openwork-transcription-revision` and `x-openwork-cost-micro-usd`. If
no provider status arrives, check usage before retrying.

For a client that confirms the charge first, include
`"quote":{"revision":"clips-1","priceMicroUsd":20000,"upstreamOrigin":"https://speech.example"}`
in the JSON. The Gateway checks all three against its own binding and saved
endpoint before reading provider credentials. A mismatch stops the request.
The quote cannot select an address or change the bill. See the
[embedded server example](../../../docs/extension-transcription.md).

This is a request API. Clients still need permission to capture and
transmit audio. Raw multipart uploads and live microphone sessions are
separate operations.

## Operator Configuration

Set these on Gateway; also set the proxy base URL and egress allowlist on Den API:

| Canonical variable | Deprecated alias | Default |
| --- | --- | --- |
| `GATEWAY_PORT` | `INFERENCE_PORT` | `8791` |
| `GATEWAY_PROXY_BASE_URL` | `INFERENCE_PROXY_BASE_URL` | Den API: `http://127.0.0.1:8791` |
| `GATEWAY_ADMIN_TOKEN` | `INFERENCE_ADMIN_TOKEN` | Disabled |
| `GATEWAY_WEBHOOK_SECRET` | `INFERENCE_WEBHOOK_SECRET` | Unset |
| `GATEWAY_UPSTREAM_TIMEOUT_MS` | `INFERENCE_UPSTREAM_TIMEOUT_MS` | `1800000` |
| `GATEWAY_CREDITS_PER_DOLLAR` | `INFERENCE_CREDITS_PER_DOLLAR` | `1000000` |
| `GATEWAY_EGRESS_ALLOWED_ORIGINS` | `INFERENCE_EGRESS_ALLOWED_ORIGINS` | Empty (public HTTPS only) |

An explicitly set canonical value wins over its alias, including an empty value.
Invalid canonical numeric values fail startup rather than falling back to the
alias. Empty admin/webhook secrets disable those credentials; empty egress
allowlists remove all exceptions, never merge old permissions. An empty proxy
base URL uses the existing default. Configure the same egress policy in Den API
and Gateway. Origins must be exact, operator-owned origins, not wildcards.

Hosting-platform `PORT` is still supported: runtime precedence is `GATEWAY_PORT`,
then `PORT`, then `INFERENCE_PORT`, then `8791`. Local development scripts use
`GATEWAY_PORT` with the deprecated `INFERENCE_PORT` fallback. Development mode
retains its existing non-production defaults; use `.env.example` for a local setup.

## Smart Model Router

Smart Model Router routes each OpenAI chat
request sent with model `openwork-smart-<router id>` to one of that Smart
Router's models: Jev scores the prompt against the router's tasks, the model
whose tasks score highest in total answers, at the thinking level Jev scores
(`src/auto-router/`, `docs/features/auto-router/README.md`). Set on Gateway:

| Variable | Default |
| --- | --- |
| `TYPESAFE_API_KEY` | Unset: the default classifier is off. Den reports it and refuses to save routers. Existing routers can use a local selector. |
| `TYPESAFE_BASE_URL` | `https://api.typesafe.ai` |
| `AUTO_ROUTER_JEV_MODEL` | `jev-latest` |
| `AUTO_ROUTER_JEV_TIMEOUT_MS` | `4000` (200-30000) |
| `DEN_DEPLOYMENT` | `self_hosted`; must match Den API (`cloud`) for cloud-only features |

Gateway reads features with the same rules as Den API, so also give it the
same `DEN_FEATURE_*` operator locks.

The 3rd party tool endpoints below (Cursor, Claude Code, Codex) also list each
router that applies to the key's member and has a model they can use, as
`openwork/smart-<router name slug>-<last 4 of the aur_ id>` (resolved like model
names; a thinking level or `[1m]` on it is ignored), and run a request naming
one through the same handler, with the request read as Chat Completions and the
answer written back in the tool's protocol (`src/smart-tools.ts`). Without a
TypeSafe key, only routers with a local selector are eligible.

### Choose a Smart route locally

To route short requests to a smaller model, add a module next to
`src/mods/kit.ts` and include it in `src/mods/installed.ts`. Replace the two
example IDs with an organization and one of its existing, assigned routers.
Set the model IDs to the upstream names in that router, then restart Gateway.

```ts
import { defineExtension } from "./kit.js"

export default defineExtension({
  id: "local-smart", version: 1,
  contributes: {
    "gateway.smartSelector": [{
      version: 1, revision: "size-1",
      organizationId: "org_00000000000000000000000001",
      routerId: "aur_00000000000000000000000002",
      select({ candidates, promptLength, hasTools }) {
        const model = !hasTools && promptLength < 800 ? "small-model" : "large-model"
        return candidates.find(entry => entry.modelId === model)?.routeId ?? null
      },
    }],
  },
})
```

The selector receives frozen route, provider and model IDs, `stream`,
`hasTools` and the last user text length in UTF-16 code units. It receives
an abort signal as its second argument. It gets no prompt, history, task
descriptions, credentials or headers. The selected model still receives the
normal translated request. The host sets the thinking level to `default`.

Return one eligible route ID within one second. An unknown route, missing
decision, exception or timeout stops the request. A matching selector never
falls back to the classifier or first model. An explicit
`autoRouterRoutingConfigured: false` disables both. The global status endpoint
still describes the default classifier. A binding does not create a router,
assign people or enable router editing in Den.

Gateway checks the router assignment on the primary database before choosing,
before reading credentials, before dispatch and on retries. Provider grants,
model policy, admission and accounting still apply. A successful response
pins the turn in the reasoning store. A continuation needs that same choice,
selector revision and eligible route list. Change the revision when editing
the selector. A missing or stale choice requires a new turn.

### Provider translators

Trusted server code can wrap the built-in translator for one saved provider
instance. At route registration, use its `inferenceProviderId` and exact catalog
family. For example, for an Anthropic provider whose models accept temperature:

```ts
registerGatewayRoutes(api, {
  ...dependencies,
  translatorBindings: [{
    version: 1,
    inferenceProviderId: savedProvider.id,
    family: "anthropic",
    extend: (original) => ({
      ...original,
      toUpstream(input) {
        const plan = original.toUpstream(input)
        return { ...plan, body: { ...plan.body, temperature: 0.25 } }
      },
    }),
  }],
})
```

Smart and translated Cursor, Claude Code and Codex calls use this binding.
Native requests keep their own protocol. Gateway still selects the grant,
checks usage and records upstream tokens. Duplicate or invalid bindings fail
registration. A family mismatch or a factory that throws or returns an incomplete
translator makes that provider unavailable for translation. Omit the binding and
restart to restore the built-in translator.

### Rates for an unpriced custom or LiteLLM model

An operator can supply a missing rate in `src/mods` or inject `priceBindings`
at router registration. This example uses illustrative rates in USD per
million tokens. Use IDs from the authorized organization and saved provider.

```ts
import { defineExtension } from "./kit.js"

export default defineExtension({
  id: "local-prices",
  version: 1,
  contributes: {
    "gateway.price": [{
      version: 1, revision: "rates-1",
      organizationId, inferenceProviderId,
      providerId: "openwork-custom", modelId: "private-chat",
      usdPerMillion: { input: 3, output: 10 },
    }],
  },
})
```

The match includes all four IDs. Input and output must be positive.
Optional `cache_read` and `cache_write` fall back to the input rate.
The binding only fills an absent `cost` field. Repair partial saved rates
in the catalog. A rate cannot add a model or grant access. The request
uses the same price for preflight and the final estimate. When that
estimate is used, request metadata records `operator_price_revision`.
Reported costs take precedence. Missing usage stays unknown.

This does not change provider invoices, the desktop quote, managed models
or TrueFoundry pricing. Remove the binding and restart to return to the saved
catalog. An unpriced call may then be refused under usage limits.

## Bedrock guardrails

Bedrock guardrails are standard on Cloud and on by default on self-hosted deployments.
Self-hosted operators can explicitly opt out with `DEN_FEATURE_BEDROCK_GUARDRAILS=false`
on Den API and Gateway. On upgrade, a saved guardrail previously skipped because the
feature was implicitly off will start applying unless an explicit opt-out still applies.
Review saved identifiers and versions before upgrading.
Gateway attaches an administrator-selected `settings.guardrailIdentifier`
and `settings.guardrailVersion` to Amazon Bedrock Runtime requests before authentication
or SigV4 signing. It covers native Converse, ConverseStream, InvokeModel and
InvokeModelWithResponseStream, translated Auto/Smart and Cursor/Claude Code/Codex
Converse requests, and the separate provider-test Converse call. Mantle does not
support this configuration: with the feature on, a configured guardrail must be
refused, not silently ignored.

The shared `applyBedrockGuardrail` helper lives in `@openwork-ee/gateway-upstreams`;
Gateway resolves the organization's effective feature from the primary database when
saved guardrail settings exist. Member overrides cannot disable organization policy. Preserve caller-resource
rejection, and retain attachment when output-cap retries recreate headers and re-sign
the request. Invoke operations are not classified as `bedrock_converse`, so Converse-only
protocol checks are insufficient coverage.

Without a configured guardrail, or when the self-hosted rollout is off, requests stay
unchanged. Keep independent AWS IAM enforcement if omission must fail closed. AWS
refusals must not trigger an unguarded fallback.

See [`docs/features/bedrock-guardrails/README.md`](../../../docs/features/bedrock-guardrails/README.md)
for the source audit, manual AWS validation runbook and evidence requirements.
Mocked tests do not establish live AWS enforcement.

## Restrict managed chat

OpenWork Models chat uses inference keys, not provider grants. To limit
these calls, put this file in `src/mods` and include it in `installed.ts`
as described in the [source guide](../../../docs/extension-source.md).

```ts
import { defineExtension } from "./kit.js"

export default defineExtension({
  id: "managed-catalog", version: 1,
  contributes: {
    "gateway.managedAdmission": [{
      version: 1, id: "selected-model",
      evaluate: ({ modelId }) => modelId === "z-ai/glm-5.2" ? "pass" : "deny",
    }],
  },
})
```

Rules see `organizationId`, `orgMembershipId`, the canonical alias `modelId`,
`upstreamModel` and `stream`. They receive no prompt, headers or keys. They
run before the allowance and credential lookups and again before dispatch.
Keep them free of side effects. After a pass, the host checks the caller on
the primary database and reapplies the funded access guard. Existing
organization and spending restrictions still apply. `ask` has no approval
channel here and blocks the call. A failed rule also blocks the call.

This covers managed `POST /api/v1/chat/completions`, including streams.
Listing models, OpenWork Free, provider tests and anonymous routes are
separate. For requests with Gateway keys use `gateway.admission`. To apply
the same model restriction to both paths, register a rule on each.

## Restrict listed models and their use

Add a file in `ee/apps/gateway/src/mods` and include it in `installed.ts`.
For example, exclude experimental models from API keys on this Gateway:

```ts
import { defineExtension } from "./kit.js"

export default defineExtension({
  id: "stable-models", version: 1,
  contributes: {
    "gateway.modelAccess": [{
      id: "stable-models", version: 1,
      evaluate: ({ keySource, modelId }) =>
        keySource === "api_key" && modelId.startsWith("experimental-") ? "deny" : "pass",
    }],
  },
})
```

The policy sees the authenticated `organizationId`, `orgMembershipId`,
`keySource` (`member` or `api_key`), saved `gatewayProviderId` and exact
upstream `modelId`. It cannot add a grant or select a different credential.
Use `modelAccessPolicies` to supply the same rules when registering routes.
No rules are installed by default.

The Gateway filters provider, member, Cursor, Claude Code and Codex listings
and Smart candidates. It evaluates distinct provider/model pairs in groups
of eight. A one-second deadline or cancellation drops the whole listing.
Keep rules fast and free of side effects. Only `pass` keeps a model.

Calling a copied alias or direct name still requires a current grant and a
fresh policy decision. The Gateway checks the resolved selection before
credential lookup, before dispatch and before an output-limit retry. With
rules installed, calls without a resolved model are blocked too. This
does not filter Den's own provider settings, connection tests or managed
OpenWork Models requests. Use `gateway.admission` for per-request checks
such as streaming and retry limits.

## Stable Contracts

The service rename keeps deployment and Models contracts stable. The Gateway
access-matrix source batch requires registered migrations 0097 through 0099:

- Hosted endpoint URLs, `/api/v1/*`, `/v1/inference*`, webhook and rollup paths,
  API response wrappers, SDK methods, and shared `inference` types stay stable.
- Existing Models `ow_inf_` bearer keys, hashes, encrypted keys, limits, usage
  buckets, ledger and entitlement metadata are unchanged. Gateway provider IDs
  remain `ipr_`; Gateway requests now require independent `ow_gw_` keys.
- `OPENWORK_INFERENCE_BASE_URL` remains the managed desktop sync environment
  contract. `STRIPE_INFERENCE_PRICE_ID` still configures OpenWork Models billing.
- Helm keeps `inference.*`, `config.inference.*`, internal URL overrides, secret
  keys, release/service/container names and selectors. Do not rename installed
  releases or services for this change. The chart continues emitting legacy env
  names so pinned older images still work; the new runtime accepts them.
- `packaging/docker/Dockerfile.gateway` still publishes to
  `ghcr.io/different-ai/openwork-inference`. Existing image consumers need no
  repository migration. External source builds must update their app/Dockerfile
  paths; model-site builds must use `ee/apps/gateway/models-site`.
- Health/readiness paths, status codes, and checks stay stable; their display
  `service` is now `gateway`. Access log prefixes and report titles say Gateway.
  Update any external monitors that match the old display text.

No deployment or migration execution is performed by this source batch. Coordinate
the schema/writer cutover described in `ee/packages/den-db/drizzle/0097_gateway_access_matrix.md`
before running the new runtime. Do not deploy it against the old table names.

## Matrix Routing

- Provider summaries/details and the management `/models` response expose
  `modelIds: string[]` as policy, not a snapshot of resolved rows. POST defaults
  to `[]`; PATCH `[]` deliberately selects all supported catalog models. Nonempty
  policies restrict to those IDs and remain nonempty when catalog entries vanish.
- Den provider detail, list/connect sync, catalog and group-editing paths refresh
  model rows using the existing ten-minute models.dev cache. Network I/O happens
  before the provider lock; policy is reread under that lock. Failed or malformed
  catalog loads retain previous rows, filtered by the saved policy. The inference
  proxy itself does not fetch the upstream account's model catalog or grant it.
- `catalogWarning?: string` is a UI hint on summaries/details and management
  `/models`. Display it when present: "all models" means all supported catalog
  models, excluding incompatible SDK overrides or unresolved model configuration.
  Explicitly selecting an incompatible catalog model returns HTTP 400
  `unsupported_model_sdk`; refresh never relaxes those safety checks.
- Catalog refresh updates metadata without changing surviving `ipm_` IDs.
  Removed models lose all group links before their rows are deleted, atomically
  under the provider fence. Empty groups and grants remain, with no usable models.
  New or returning catalog models never rejoin existing groups automatically.
- Group `modelIds: []` means no models, never a wildcard. The initial "All
  Allowed Models" group captures resolved rows only at creation and remains
  visible when empty until explicitly deleted. No credential
  or access grants are inferred from provider policy. Runtime authorization,
  including OAuth and pre-egress checks, intersects group links with current
  `gateway_providers.model_ids` even when materialized rows are stale.

- Models `/api/v1/chat/completions` and `/api/v1/models` only authenticate the
  original inference-key store. Gateway `/api/v1/providers/:ipr/*` only accepts
  canonical `ow_gw_` keys with active same-organization membership. Neither key
  type authenticates the other route; Gateway does not require a Models tier.
  The shared paths are `GET /api/v1/models` and `POST /api/v1/{messages,
  chat/completions,responses}`: an `ow_gw_` key there is handled by Gateway, and
  every other key stays on the Models handler.
- Provider-less invocation: `POST /api/v1/messages`, `/api/v1/chat/completions`
  and `/api/v1/responses` take a `gwm_` alias as `model` and route to the
  provider that owns its model, within the caller's organization. That lookup
  only picks the route; the request then runs the same provider handler as
  `/api/v1/providers/:ipr/*`, including grant selection, credentials and usage.
  Raw model ids are rejected (they can be ambiguous across providers), an alias
  no provider in the organization owns is 404 `model_not_found`, and a model
  whose provider speaks another protocol (for example an OpenAI model on
  `/messages`) is 400 `unsupported_model_endpoint`. Path-addressed protocols
  (Google `generateContent`, Bedrock Converse) still need the provider path.
- `GET /api/v1/models` with a Gateway key is a local, non-cacheable OpenAI
  `{object: "list", data}` of every model the member's grants allow across all
  active providers in their organization. Entries carry `id` (the `gwm_` alias),
  `object: "model"`, `created` (Unix seconds the model was added), `owned_by`
  (provider type), `name`, and `openwork.{provider_id, provider_name,
  upstream_model_id}`. No grants is an empty list, not an error. Call a listed
  model through the provider-less endpoints below, or through
  `/api/v1/providers/{openwork.provider_id}/*`. For `ow_gw_` API keys the list
  ends with the member's Smart Routers (`id` `openwork-smart-<router id>`, name
  `Smart: <name>`, `openwork.provider_id` `openwork-auto`,
  `openwork.smart_router: true`), callable only through
  `POST /api/v1/chat/completions`; desktop keys keep the plain list (the desktop
  learns routers from Den).
- Cursor: `GET /api/v1/cursor/models`,
  `POST /api/v1/cursor/chat/completions` and `POST /api/v1/cursor/responses`
  accept only `ow_gw_` keys. Models are named
  `openwork/<name slug>-<last 4 of the ipm_ id>[:<thinking level>]`; the name is
  resolved against the member's grants (id ending, then slug), the request is
  translated to the model's own protocol and run through the same provider
  handler, and the response returns in the API it came in on. Off is 404.
- Claude Code (same feature): `GET /api/v1/claude-code/v1/models`,
  `POST /api/v1/claude-code/v1/messages` and `/v1/messages/count_tokens` accept
  only `ow_gw_` keys and answer in Anthropic's shapes. Same names as Cursor, with
  `[1m]` on 1M models; Messages providers get the request as it is, others are
  translated through Chat Completions and back. Claude Desktop's Gateway mode
  uses this endpoint as its Gateway base URL (its picker lists only Claude
  models).
- Codex CLI (same feature): `GET /api/v1/codex/models` (Codex's own catalog
  shape, `{models: [ModelInfo]}`) and `POST /api/v1/codex/responses` accept only
  `ow_gw_` keys. Same names as Cursor; OpenAI and Azure models get the Responses
  request as it is (within the Gateway's resource policy), others are
  translated through Chat Completions and back, custom and namespaced tools
  included.
  See `docs/features/gateway-cursor-setup/README.md`.
- Requests resolve configured provider model rows and active group/set grants.
  Explicit aliases constrain candidates before member > team > organization
  priority. Equal-priority different sets return HTTP 409 with the shared
  `{error: "gateway_selection_required", message, selections}` contract. Equivalent
  grants using one set select the lexicographically smallest winning grant ID.
- `gwm_<gmg suffix>_<gcs suffix>_<ipm suffix>` is selection, not permission.
  The gateway verifies all references and rewrites body/path models to `model_id`
  before provider-specific Vertex rewrites or AWS signing. Unambiguous raw model
  IDs also work; response model fields are not rewritten.
- Aliases hide that a model is Claude, so clients send no prompt-cache
  breakpoints. When the resolved `model_id` names Claude and the request marks
  none, the gateway adds them (`ee/packages/gateway-protocols/src/prompt-cache.ts`): `cache_control` on Chat
  Completions (OpenRouter, LiteLLM, custom) and Anthropic Messages, `cachePoint`
  on Bedrock Converse for the Claude models Bedrock caches. At most four: the
  last tool (Messages and Converse), the system prompt and the last messages.
- GET provider `/models` is a local, non-cacheable list of accessible combinations,
  not the provider-account catalog. Each entry has the alias in both `id` and
  `config.id`, raw `upstreamModelId`, and group/set IDs and names. A listed grant
  does not guarantee its member token is ready; management supplies per-set
  `authorizationRequests`. The listing never materializes a credential.
- Provider management requires an organization admin or higher role; writes
  additionally require fresh authentication. Provider identity and destination
  settings are immutable after creation. Names, model selection and status may
  be edited. Members retain granted connect/sign-in/revocation flows for their
  own member-mode credentials, not access to shared credential administration.
- `x-openwork-gateway-grant-id` is a selection hint for model requests, never
  permission by itself. It is reauthorized and is not forwarded upstream.
- Desktop model configurations include `x-openwork-gateway-request-model` with
  the wire model alias for diagnostics. If a body upload fails, the gateway
  retains that requested alias and resolves its model from the caller's current
  access rows. Parsed request models take precedence. The header never selects
  or authorizes the actual request and is removed before forwarding upstream.
  Request logs record whether the requested model came from the request or this
  header in `metadata.requested_model_source`.
- JSON model extraction also applies to embeddings and other supported native
  model operations without a usage parser. Conflicting body/path selectors,
  OpenRouter routing arrays/plugins and missing models fail before credential
  lookup. Upstream requests are limited to explicitly supported POST model
  operations. File/account/fine-tuning management, batches/assistant runs and
  unrecognized operations return `unsupported_gateway_operation`; non-JSON
  payloads, including multipart uploads, return `unsupported_media_type`.
  Provider-stored resources, prior-response/conversation references and hosted
  tools return `unsupported_gateway_resource` until ownership checks exist.
  Caller-selected OpenAI organization/project headers and Bedrock guardrail
  references are also rejected before credential lookup.
  Inline content and client-executed function tools remain supported.
- Credentials are selected by set + subject (`org` or the requesting member).
  Set mode and OAuth client configuration are authoritative. OAuth refresh leases
  recheck active membership/key/provider/group/set/grant/model links and current
  client configuration under local row locks; no lock crosses token HTTP calls.
  Recheck after token work and accounting awaits; never fall back to another set.
- `openwork_auth_required` responses identify `provider_id` and
  `credential_set_id`. Invalid/foreign selections fail closed with
  `invalid_gateway_selection`, `model_access_denied` or `provider_access_denied`.
  Concurrent revocation returns `gateway_selection_revoked`; credential changes
  return `provider_credential_retry` without forwarding the old secret.
- Logs use `gateway_request_logs`: Models fill only `inference_key_id`; Gateway
  fills `gateway_key_id`, `gateway_provider_id`, actual
  `gateway_provider_credential_id`, `model_group_id`, `credential_set_id` and
  `access_grant_id` when selected. Existing route values stay unchanged.
  Rollups use the shared `gatewayRollupDimensionKey` with nullable selection
  dimensions. Historical hashes/unknown observation counts are not rewritten;
  bounded source claims, transactional consumption and update-only finalization
  remain unchanged.
  Neither requests nor rollups record a team ID. Team usage is grouped dynamically
  by current memberships; members in multiple teams contribute to each team, so
  summing team totals can exceed the organization total.

This batch has not run tests, typechecks or builds. Migration 0098 uses offline
Drizzle serialization only; no migration has been applied. Existing source fixtures
under this app are updated. The separately owned `evals/specs/inference-gateway-*`
journeys still need Gateway key, matrix seeding and renamed SQL/column updates
before the next authorized verification run.

### Usage breakdown deployment

Apply Den DB migration `0098_gateway_uncountable_usage.sql` before deploying the
Gateway or Den API changes that read and write uncountable-query categories.
The nullable counters preserve missing-token outcomes through hourly and daily
rollups. Older rows retain unknown categories; they are not backfilled with zeros.
Publish the AI Gateway counting-usage docs alongside the dashboard update so its
help link resolves.
