# Connect a reviewed extension to a service

**ALPHA · Experimental.** [OpenWork extensions](README.md) are off by default on Cloud and self-hosted deployments. A signed-in member needs effective [`openworkModules` access](../../../packages/features/src/flags/openwork-modules.ts). A missing or unverifiable grant blocks access.

If you write the UI, [import a typed server function](FUNCTIONS.md). The build generates the client from the reviewed TypeScript entry. This guide is for operators running the service that answers those calls.

## Choose where the service runs

| Setup | What runs where |
| --- | --- |
| [Offline example](FUNCTIONS.md#run-the-example) | A signed-out development app talks to a local Node service. The demo model runs locally and the example ledger records test charges. |
| [`openwork dev --account current`](DEV.md) | A local worker and SQLite use a verified account and installation. The service listens on loopback. Real Gateway inference uses the member's grants and can incur charges. |
| [Operator-managed installation](SOURCE.md#identity-and-execution) | The local OpenWork server can call a separately operated HTTPS service. The operator provides authentication, transport security, data isolation, policy and metering. |

The [Node reference host](../../../packages/module-host/README.md) listens on `127.0.0.1`. It runs trusted server code in its process. Reviewed React runs with the page's privileges. Neither is a sandbox for arbitrary code.

## Bind a release

1. [Review and build](FUNCTIONS.md#run-the-example) the release. Pin `OPENWORK_UI_RELEASE` and `OPENWORK_UI_DIGEST` at app build or Vite startup. Check the organization and approve the exact digest.
2. On the service, [install the functions](FUNCTIONS.md#operator-installation) with an explicit resource allowlist. Grant only the required operations and dependencies at the organization, installation, account and short-lived grant levels. Install provider bindings separately. A model call needs its own Gateway permission.
3. Supply `OPENWORK_UI_SERVICES` privately to the local OpenWork server. The [binding schema](../../../apps/server/src/module-services.ts) requires the release `digest`, service `origin`, bearer `token`, expected `member`, `scope`, a `services` map from source IDs to allowed operation names and a `provider` for transcription or `null`. Use the generated action names from review. Keep routing and secrets out of client source and manifests.

For a signed-in installation, `scope` contains `denOrigin`, `organizationId` and `userId`. The [desktop policy](../../../apps/server/src/managed-desktop-policy.ts) checks these against the active session and member. The broker requires a person whose `actor` and `member` both match the expected user ID. The service must bind its grant to the correct installation. The connected development preview also checks the installation explicitly through its private `localAccount` binding. Selecting a different UI app grants no access.

## Trace one call

The [Handoff server](../../../examples/modules/composition/handoff/server.ts) exports `countWords`. In its reviewed client you can call it with ordinary TypeScript.

```ts
import { countWords } from "./server"

async function example() {
  const { words } = await countWords("Ready for review")
  return words
}
```

### App to local broker

The [app client](../../../apps/app/src/react-app/kernel/modules/services.ts) uses the host-authenticated loopback route `/modules/services/:digest`. A GET returns `{ provider, services }` filtered to available operations. A POST sends the following JSON when you supply `note:count` as the request ID. The client normally generates a fresh UUID.

```json
{
  "source": "handoff",
  "operation": "rpc-handoff.count-words@1",
  "input": { "text": "Ready for review" },
  "requestId": "note:count"
}
```

### Broker to service

The broker uses a fixed origin with HTTPS or local `http://127.0.0.1` and rejects redirects. Both requests use `Authorization: Bearer <grant>`. The [reference listener](../../../packages/module-host/http.mjs) expects a 43-character base64url token. It exposes no administration endpoints.

**GET `/v1/actions`** runs before each invocation. The service returns the authenticated identity, grant expiry in Unix milliseconds and permitted external operations. This excerpt shows one generated operation. The local example leaves chat tools disabled.

```json
{
  "identity": { "org": "local", "actor": "seller", "member": "seller", "kind": "person", "app": "workspace" },
  "expires": 1900000000000,
  "operations": [{
    "action": "rpc-handoff.count-words@1",
    "title": "Count words",
    "permission": "rpc-handoff.count-words@1",
    "visibility": "external",
    "effect": "provider",
    "requiresRequest": true,
    "source": "handoff",
    "export": "countWords",
    "tool": false,
    "schema": {
      "type": "object", "properties": { "text": { "type": "string" } },
      "required": ["text"], "additionalProperties": false
    },
    "output": {
      "type": "object", "properties": { "words": { "type": "number" } },
      "required": ["words"], "additionalProperties": false
    }
  }]
}
```

The broker intersects available names with the approved source map. The [reference host](../../../packages/module-host/protocol.mjs) supports `read`, `write` and `provider` effects. Internal operations stay off HTTP. The broker requires IDs for writes and operations marked `requiresRequest`. Every generated function uses `provider` and requires an ID, even for a pure calculation. The service must enforce expiry, visibility, authorization, record access and validation again when called.

**POST `/v1/call`** uses `Content-Type: application/json`. The broker derives a scoped `request` from the caller's ID, deployment scope, organization, actor, installation, source and operation family. Treat it as opaque. The service receives the action, input and request ID only. It resolves the caller from the bearer grant.

```json
{
  "action": "rpc-handoff.count-words@1",
  "input": { "text": "Ready for review" },
  "request": "923285de0d523d0b4f87b1a7fe01875bd81249f70b3826f11dbfbfa1572e1be6"
}
```

Success returns the JSON value directly, here `{"words":3}`. A void function returns `null` on the wire. The [generated client](../../../packages/module-host/source/rpc-client.mjs) validates the result against the reviewed signature. The reference service returns `{ code, message }` on failure. The broker maps service 401, 403 and 404 to 403, preserves 409 as a conflict and reports other upstream failures as 502.

## Handle retries and revocation

- The broker limits each request body and service response to 1 MiB and uses a 25-second timeout across discovery and invocation. The reference host's provider deadline defaults to 30 seconds, shortened by grant expiry or organization hours. Pass `request().signal` downstream and respect `request().deadline`.
- For a retry, [use `withRequest`](FUNCTIONS.md#retry-one-operation) with the original ID and arguments. The reference host scopes receipts to organization, actor, installation, operation and request. It rechecks authority before replay. Changed input or a retired approval can cause a conflict. [Reconcile uncertain provider effects](../../../packages/module-host/README.md#recovering-a-provider-call) before resubmitting. Cancellation or a lost reply cannot undo accepted work.
- The broker rechecks access before dispatch and before returning a result. Revoke the service grant and uninstall the functions to withdraw access. An independent service must enforce revocation itself. UI restore cannot undo writes.

## Chat tools and limits

Mark a server export with `@tool`, select it at installation and explicitly grant it to a distinct agent. The [connected preview](DEV.md#give-chat-read-only-tools) uses one host-managed MCP bridge and a separate agent grant. It can delegate `identity.read` and `storage.read` for that member. It rechecks discovery on each call and caps serialized results at 256 KiB. A person grant does not enable chat tools.

The inventory describes operations at an already bound service. OpenWork does not generate a client from a remote catalog, register arbitrary language backends, deploy workers or ship a workerd adapter for this protocol. The declarative manifest's `remote` field and `openwork publish` use the separate [organization module path](README.md#choose-where-an-action-runs).

Run the [broker](../../../apps/server/test/module-service-retry.test.ts) and [tool](../../../apps/server/test/module-tool-mcp.test.ts) checks from the repository root with Node 24.24 and installed dependencies. They use loopback services and synthetic inputs.

```sh
pnpm --dir apps/server exec node --conditions=development --import tsx --test test/module-service-retry.test.ts test/module-tool-mcp.test.ts
```
