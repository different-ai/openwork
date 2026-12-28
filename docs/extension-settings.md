# Restrict a settings panel and its server routes

For a shared workstation, the operator can manage environment variables
outside the app. Users still need the other settings and a way to sign out.
Install both files below in their respective [source lists](extension-source.md).
Rebuild the app and the server.

## Desktop

Save `sealed-environment.ts` in `apps/app/src/react-app/kernel/mods`.

```ts
import { defineExtension } from "./kit.js";

export default defineExtension({
  id: "sealed-environment", version: 1,
  contributes: {
    "desktop.settings": [{
      version: 1, id: "sealed-environment",
      evaluate: ({ tab }) => tab === "environment" ? "deny" : "pass",
    }],
  },
});
```

At startup the app evaluates one decision per canonical settings tab.
The policy sees just `tab`. For example, `skills` maps to `extensions`
and `recovery` maps to `advanced`. Only `pass` leaves a tab available,
subject to existing restrictions. There is no prompt at startup. Account
remains available even if every rule fails.

The Environment card and sidebar link disappear. The command palette
omits the panel. A saved link opens Account instead. A desktop control
request for the panel returns a refusal.

![Environment available in two places](evidence/settings-before.png)
![Environment restricted in both places](evidence/settings-after.png)

## Server

Save `sealed-environment.ts` in `apps/server/src/mods`.

```ts
import { defineExtension } from "./kit.js";

export default defineExtension({
  id: "sealed-environment", version: 1,
  contributes: {
    "server.request": [{
      version: 1, id: "sealed-environment",
      evaluate: ({ route }) => route === "/env" || route.startsWith("/env/") ? "deny" : "pass",
    }],
  },
});
```

The server checks route templates such as `/env/:key` without exposing
the name or value to the rule. Even an authenticated host request to
list, read, change or delete variables or update their status returns 403.
These routes are independent of shell access, process environments and
direct file edits. A tab decision alone cannot protect those operations.

To restore the panel and the routes, remove both imports and entries,
then rebuild and restart both hosts.

## Keep a workstation setup fixed

A shared workstation can keep its current models, tools and permissions.
People can still use the current setup, change appearance and open Account.
Install the desktop and server modules in the same build.

### Desktop module

```ts
import { defineExtension } from "./kit.js";

const managed = new Set([
  "ai", "ollama", "cloud-providers", "preferences", "extensions", "permissions",
  "environment", "advanced", "import",
]);

export default defineExtension({
  id: "fixed-settings", version: 1,
  contributes: {
    "desktop.settings": [{
      id: "fixed-settings", version: 1,
      evaluate: ({ tab }) => managed.has(tab) ? "deny" : "pass",
    }],
  },
});
```

### Server module

```ts
import { defineExtension } from "./kit.js";

export default defineExtension({
  id: "fixed-settings", version: 1,
  contributes: {
    "server.management": [{
      id: "fixed-settings", version: 1,
      evaluate: ({ resource, access }) =>
        access === "change" || resource === "environment" || resource === "tokens" ? "deny" : "pass",
    }],
  },
});
```

`server.management` adds `resource` and `access` to the [request facts](extension-source.md#restrict-requests-across-the-server).
It sees a route template or `/*`, never the requested account name, key,
query, authorization header or body. The host checks registered routes,
workspace aliases and both engine proxies. An `ask` from either policy
uses one trusted confirmation for that request. A denial from either wins.
Both policies run again after approval. A callback without a known actor
cannot ask for confirmation.

| Resource | Examples |
| --- | --- |
| `providers` | Default model, disabled providers, sync, sign-in, engine auth and models |
| `connections` | Shared v2 integration accounts for providers and MCP |
| `mcp` | Server setup, enablement, OAuth callback and reconciliation |
| `plugins`, `skills`, `commands` | Installed plugins, skill folders and command definitions |
| `configuration`, `imports` | Workspace and engine config, Connect state, reload, imports |
| `permissions` | Folder grants, permission mode and sandbox settings |
| `environment`, `tokens` | Environment variables and client tokens |
| `engine-other` | Other non-read engine requests outside `/session` |

GET, HEAD and the two skill content reads count as `read`. OAuth callbacks
count as `change` even on GET. Ordinary session requests, including tool
replies, stay outside this policy. The example also declines unrecognized
engine writes outside sessions. Review this choice for your engine.

The grouping describes the entry point. To lock connections, include
shared configuration, imports, environment and integration accounts.
Grant changes, provider use, tool invocation and direct file or shell access
have separate controls. This policy covers incoming server requests, not
background sync, direct Den requests or an independent engine client.
Keep a way to restore the source and restart outside the app.
