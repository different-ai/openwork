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
