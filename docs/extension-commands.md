# Run a server action from the command palette

One example: the team shares studio hours, and the studio server knows
the local time. Let people check the hours from any connected desktop.
An agent can call the same operation through [MCP](extension-action-mcp.md).

Save each file as `studio-hours.ts` in the indicated folder. Import it in
that folder's [installation list](extension-source.md) and include it in
`compose`. Rebuild and restart both processes.

## Server · `apps/server/src/mods`

```ts
import { defineExtension } from "./kit.js";

export default defineExtension({
  id: "studio-hours", version: 1,
  contributes: {
    "server.extensionAction": [{
      version: 1, extensionId: "studio-hours", action: "check",
      title: "Check studio hours", description: "Check the studio’s local opening hours.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      handle({ args }) {
        if (Object.keys(args).length) return { ok: false };
        const hour = new Date().getHours();
        return { ok: true, open: hour >= 9 && hour < 17 };
      },
    }],
  },
});
```

## Desktop · `apps/app/src/react-app/kernel/mods`

```ts
import { defineExtension } from "./kit.js";

export default defineExtension({
  id: "studio-hours", version: 1,
  contributes: {
    "desktop.command": [{
      version: 1, extensionId: "studio-hours", action: "check",
      label: "Check studio hours", keywords: ["opening", "closing"],
      message({ open }) {
        if (typeof open !== "boolean") throw new Error("Missing status");
        return open ? "The studio is open until 5 pm." : "The studio is closed. Hours: 9 am to 5 pm.";
      },
    }],
  },
});
```

Open the command palette and search for **Check studio hours**. To bind a
key, use the action list in keyboard shortcuts. New commands start without
a shortcut. Remove the desktop registration and restart to remove both paths.

![The installed studio command in the palette](evidence/command-palette.png)

![The same command with a key assigned in Settings](evidence/command-shortcut.png)

The desktop looks up the action by the pair `extensionId` and `action`.
It calls the selected workspace server once, using the client credential.
An optional `args()` returns the action's input object. The desktop adds
the workspace ID as context. The server must validate input and authorize
access independently of that context. There is no automatic draft sharing.

Only a successful `{ ok: true, ... }` reply reaches `message`. Return a
short status suitable for display. Concurrent triggers of the same command
are ignored. Changing workspace cancels the request and discards late replies.
The server may already have performed the work. Check before retrying.

## Run the command while another app has focus

Add this property beside `"desktop.command"` in the desktop file above:

```ts
"desktop.globalShortcut": [{
  version: 1, extensionId: "studio-hours", action: "check", letter: "U",
}],
```

In the desktop app, press **Command+Option+Shift+U** on macOS or
**Ctrl+Alt+Shift+U** elsewhere. OpenWork keeps the other app in front.
The normal status message appears inside OpenWork. The shortcut does not
read the selection, the clipboard or the draft. Use it for operations
that make sense without a visible prompt. The server still makes its own
access and approval decisions.

Choose up to eight distinct letters from A to Z for installed commands. This is
an explicit source setting independent of in-app keyboard preferences.
The desktop registers the set while a workspace session has a server
connection. If a key is unavailable, the whole set is released and the
palette still works. Remove the property and rebuild to disable global
keys. A browser alone cannot register them. These are trigger events,
not key-down and key-up pairs for hold-to-talk.
