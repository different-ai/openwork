# Extension actions over MCP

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
