# Run an action in another language

Use `defineProcessAction` for an operator-installed, single-process program
that reads one JSON object from stdin and prints one JSON object to stdout.
Python, Node and compiled programs all use the same protocol. This is trusted
server code: run it under a dedicated OS account. The process has that
account's file and network access. Keep the program and working directory
outside user-writable workspaces.

For example, save this as `/opt/labels/count.py`:

```py
import json, sys

label = json.load(sys.stdin)["label"]
print(json.dumps({"words": len(label.split())}))
```

Create a server module in `apps/server/src/mods`:

```ts
import { z } from "zod";
import { defineExtension, defineProcessAction } from "./kit.js";

export default defineExtension({
  id: "labels", version: 1,
  contributes: {
    "server.extensionAction": [defineProcessAction({
      extensionId: "labels", action: "count",
      title: "Count words", description: "Count words in a label.",
      executable: "/usr/bin/python3", cwd: "/opt/labels",
      argv: ["-I", "count.py"],
      input: { label: z.string().max(1024) },
      output: { words: z.number().int().nonnegative() },
    })],
  },
});
```

Follow [source installation](extension-source.md) and restart the server.
For an embedded server you can pass the action in `extensionActions`.
Grant [runtime MCP access](extension-action-mcp.md) with
`{ extensionId: "labels", action: "count", argumentKeys: ["label"] }`.
The authenticated HTTP action and MCP call share the same admission,
read-only check and strict argument schema. `{"label":"a small example"}`
returns `{"ok":true,"result":{"words":3}}`.

The operator fixes the executable, directory and arguments. The host supplies
only a locale in the environment and sends validated data on stdin, without
the caller's context, credentials or HTTP headers. Both messages are limited
to 60 KiB. Extra fields, invalid UTF-8 output, nonzero exit and multiple JSON
values fail. Standard error is discarded.

Each registration allows one concurrent call by default (`concurrency`: 1–16).
Excess calls fail immediately. The timeout is five seconds (`timeoutMs`: 1–60000).
Cancellation and timeout stop the direct child. Use a supervised service for
background jobs, descendants or live streams. A failed call can already have
had an effect; the host does not retry it.
