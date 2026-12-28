# Extension actions over MCP

## Connect an agent over stdio

Use a trusted OpenWork source checkout with its dependencies installed.
Set the agent's working directory to `apps/server`. Supply the caller's
ordinary client bearer credential through the launcher's secret environment
as `OPENWORK_EXTENSION_CLIENT_TOKEN`. Keep it out of command arguments,
source and chat. Start a separate process per caller.

```sh
node --conditions=development --import tsx scripts/extension-actions-mcp.ts \
  http://127.0.0.1:8787 \
  '[{"extensionId":"reading-time","action":"estimate","argumentKeys":["text"]}]'
```

Use the actual server origin and installed actions. For a remote server
use HTTPS. Only numeric loopback addresses `127.0.0.1` and `[::1]` allow
plain HTTP. Redirects are refused. The origin and action list come from
the operator; the tools cannot change them. A missing selection grants
nothing. The agent cannot install source or answer approval prompts here.

Ask the agent to list available extension actions, then call the selected
one. The adapter fetches a fresh catalog on discovery and the server checks
access on each invocation. The raw catalog is limited to 1 MiB, an action
response to 64 KiB, and each request to 60 seconds. A cancellation or
timeout can interrupt delivery after work has started.

## Embed in an SDK server

Register once per caller, before connecting an SDK `Server`. The adapter claims
`tools/list` and `tools/call` and refuses to replace existing handlers. Only
expose actions whose HTTP route enforces the required permissions and approvals.

```ts
// From apps/server/src, with an existing server and authenticated JSON client:
import { registerExtensionActionMcp } from "./extensions/action-mcp.js";

registerExtensionActionMcp(server, {
  request: hostReadRequest,
  actions: [
    { extensionId: "openai-image-generation", action: "status" },
    // For an installed example action accepting { payload }:
    { extensionId: "example", action: "echo", argumentKeys: ["payload"] },
  ],
});
await server.connect(transport);
```

`request(path, { method, signal, body? })` uses the caller's ordinary authenticated
HTTP client. Forward the signal, send `body` as JSON text, reject non-2xx statuses
and return parsed JSON. Use the normal client path without preapproved requests.

- `openwork_extension_actions` takes `{}`. It reads `GET /experimental/extensions/actions`
  and returns only configured pairs, with their schemas and allowed argument keys.
- `openwork_extension_call` takes `{ extensionId, action, args? }`. It sends only
  those fields to `POST /experimental/extensions/call`. Omitted `argumentKeys`
  permits no arguments. The host validates values and decides admission on every call.

Success is JSON text (`ok: true`). The adapter limits POST bodies and result text
to 64 KiB each. An MCP `isError` after dispatch does not prove an action had no
effect. Check its outcome before retrying.

From `apps/server`, run `node --conditions=development --import tsx --test test/extension-action-mcp.test.ts`.
