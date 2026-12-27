# Supply the session engine for a self-hosted server

An operator can replace the session backend on a dedicated server. The
server still authenticates the caller, selects the workspace, checks
permissions and handles the HTTP connection. The adapter owns session
history, turn execution, usage and any remote service it calls. Install
only code you trust with the server process and the contents of the chat.

Register one module in the [server kit](extension-source.md). An embedded
host can instead pass `sessionHarnesses: [adapter]` to `startEmbeddedServer`.
Here `openSessionStore` is your own implementation:

```ts
import { defineExtension } from "./kit.js";
import { openSessionStore } from "./session-store.js";

export default defineExtension({
  id: "local-chat", version: 1,
  contributes: {
    "session.harness": [{
      version: 1, key: "local-chat",
      open({ id, directory, signal }) {
        const store = openSessionStore({ id, directory });
        signal.addEventListener("abort", () => store.close(), { once: true });
        return request => store.handle(request);
      },
    }],
  },
});
```

`open` runs on the first request for each workspace. Scope all storage,
including the event stream, to that workspace. Use the supplied directory
and ID, never a location in the body. The request has a synthetic origin,
selected query fields, a cancellation signal, and up to 2 MiB of JSON
input. It contains no host headers. Use a fixed service address and
server-held credentials if the store is a separate process.

## Protocol

Use OpenCode v1 request and response shapes on these paths:

| Path | Operations |
| --- | --- |
| `/session` | List and create |
| `/session/ses_…` | Read, update and delete |
| `/session/ses_…/message` | Read the transcript and send a turn |
| `/session/ses_…/prompt_async`, `/session/ses_…/abort` | Start or interrupt a turn |
| `/event`, `/global/event` | Workspace events over `text/event-stream` |
| `/provider`, `/config/providers`, `/agent`, `/permission`, `/question`, `/session/status` | Read discovery and status |

Session lookups must return the session's directory. The host checks
ownership before forwarding session mutations. The adapter should return
404 for IDs outside the workspace. Return `application/json` for ordinary
responses or an empty body when appropriate. Only include public diagnostics
in the response body. Exceptions and redirects yield a generic 503. The
host never replays the request through OpenCode.

The [server test](../apps/server/test/session-harness.test.ts) is an
executable example with two workspaces and an in-memory store. It uses
the existing authenticated workspace and legacy HTTP routes.

## Switch back

Use a separate server profile without a configured engine URL, enabled v2
engine or native task recovery. The adapter does not implement terminal,
provider sign-in, permission replies, native history migration or task
recovery. A managed v2-only requirement stops the adapter. To switch back,
finish active work, export history from your store, remove the registration
and restart with the original profile. OpenCode does not import that history.
