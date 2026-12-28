# Customize a trusted OpenWork build

Start with [the recipe CLI and source MCP server](../extensions/README.md)
for reviewed installation and upgrades. The manual approach below uses the
same registration points. A checkout with hand-edited import lists needs
manual updates.

Each host imports a list of local TypeScript files. The same extension ID
can contribute to several hosts. Only its desktop file reaches the browser.
Keep credentials in the host. Source runs with the privileges of its process.
Review it as application code before building or starting a development server.

| Host | Source folder | Accepted contributions |
| --- | --- | --- |
| Server | `apps/server/src/mods` | `server.extensionAction`, `extensions.call`, `attachments.add`, `workspace.request`, `server.request`, `server.approval`, `computer.executor`, `sandbox.provider`, `session.harness`, `models.image`, [`models.transcribe`](extension-transcription.md) |
| Desktop | `apps/app/src/react-app/kernel/mods` | `desktop.view`, `desktop.dictation`, `desktop.command`, `desktop.permission`, [`desktop.globalShortcut`](extension-commands.md#run-the-command-while-another-app-has-focus), [`desktop.settings`](extension-settings.md) |
| Gateway | `ee/apps/gateway/src/mods` | `gateway.admission`, `gateway.managedAdmission`, `gateway.translator`, `gateway.price`, `gateway.chatCodec`, `gateway.transcription`, [`gateway.modelAccess`](../ee/apps/gateway/README.md#restrict-listed-models-and-their-use), [`gateway.smartSelector`](../ee/apps/gateway/README.md#choose-a-smart-route-locally) |
| Den API | `ee/apps/den-api/src/mods` | `tool.permission` |

Use `pnpm extensions points` for the types and examples in this checkout.
For a [workspace sandbox](extension-sandboxes.md), supply the guest provider
for one project. The server still decides access and when to replace a guest.
For a [session harness](session-harness.md), supply a backend on a dedicated
server. See the [Gateway guide](../ee/apps/gateway/README.md) for provider
pricing, custom payloads and short audio clips.

## Restrict requests across the server

`server.request` covers registered HTTP handlers and the three engine
proxy paths. For example, to restrict new requests to weekday work hours:

```ts
import { defineExtension } from "./kit.js";
const clock = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles", weekday: "short", hour: "numeric", hourCycle: "h23",
});
export default defineExtension({
  id: "working-hours", version: 1,
  contributes: {
    "server.request": [{
      version: 1, id: "schedule",
      evaluate({ actor }) {
        if (actor === "host") return "pass";
        const parts = Object.fromEntries(clock.formatToParts().map(p => [p.type, p.value]));
        const hour = Number(parts.hour);
        return ["Mon", "Tue", "Wed", "Thu", "Fri"].includes(parts.weekday)
          && hour >= 9 && hour < 17 ? "pass" : "deny";
      },
    }],
  },
});
```

The host supplies `method`, route template, `surface`, `auth`, `actor`,
`scope` and known `workspaceId`. Unknown engine paths become `/*`. Routes
that authenticate inside their handler report `unresolved` and null scope.
The sample exempts host-token requests, not owner bearer tokens. A pass
cannot grant a permission. An `ask` requires a trusted `confirmServerRequest`
callback on the embedded host and an identified actor. It covers one
request to the route, never approval of a specific file or payment. Both
policy and bearer scope are checked again after the answer.

Health probes, static UI and OPTIONS stay available. This gates new server
requests, including callbacks and anonymous inference. It cannot stop
already running work, a direct call to a different service, or a local UI.
Keep an operator path to disable the rule and restart the server.

## Require confirmation for selected writes

`server.approval` runs when a built-in handler requests approval, even
in automatic mode. For example, forbid skill changes and require the host
to review individual file edits and batches:

```ts
import { defineExtension } from "./kit.js";

export default defineExtension({
  id: "review-edits", version: 1,
  contributes: {
    "server.approval": [{
      version: 1, id: "project-edits",
      evaluate({ action }) {
        if (action === "skills.upsert" || action === "skills.delete") return "deny";
        if (action === "workspace.file.write" || action === "workspace.files.session.ops") return "ask";
        return "pass";
      },
    }],
  },
});
```

Rules receive the action name, workspace ID, actor type, scope and path
count. The handler keeps the paths, summary and file contents. An `ask`
uses the existing approval queue. A trusted host presents the request
from `GET /approvals` and returns the user's decision with
`POST /approvals/:id` and `{"reply":"allow"}` or `{"reply":"deny"}`.
Only host-token requests can see and answer a policy prompt. A remote
owner token cannot approve it. Keep the host token with the decision UI.

The server checks the policies and the caller again after confirmation.
Timeout, disconnection and denial cancel the pending change. `pass`
preserves manual review. Only handlers that request approval participate:
use `server.request` to restrict other routes. This rule does not govern
shell writes, third-party services or the engine's own tool approvals.

## Restrict composer input

`desktop.permission` decides which input methods are available when the
app starts. Use it for a fixed build policy. Each rule receives a surface
(`session` or `text`) and an operation (`attachments.pick`,
`attachments.paste`, `attachments.drop` or `dictation.start`). It never
receives file names, clipboard data or audio. For example, keep the file
picker but block dropping files into a chat:

```ts
import { defineExtension } from "./kit.js";

export default defineExtension({
  id: "choose-files", version: 1,
  contributes: {
    "desktop.permission": [{
      version: 1, id: "drop",
      evaluate: ({ operation }) => operation === "attachments.drop" ? "deny" : "pass",
    }],
  },
});
```

Startup checks the combinations in parallel. Only `pass` leaves the
input method available; `ask` has no prompt here. Errors and timeouts
block the affected operation. Restart to refresh the decisions. Pick
and drop include folders. A dictation restriction also stops the composer
shortcut and hold gesture. It cannot disable an operating system feature.

For server enforcement, pair the desktop change with `attachments.add`,
as in [text-only revision 2](../extensions/recipes/text-only/2). Neither
rule removes files already in a draft or limits ordinary text and
workspace references. Review other file transports separately.

![Revision 1 allowed three files into a draft](evidence/permission-before.png)

![Revision 2 blocked the same attempts and kept the text](evidence/permission-after.png)

## A server action with a restriction

To run the implementation in Python or another language, use a
[process action](extension-workers.md) in the same list.

Save this as `apps/server/src/mods/reading-time.ts`:

```ts
import { defineExtension } from "./kit.js";

export default defineExtension({
  id: "reading-time",
  version: 1,
  contributes: {
    "server.extensionAction": [{
      version: 1, extensionId: "reading-time", action: "estimate",
      title: "Estimate reading time", description: "Count minutes for the supplied text.",
      inputSchema: {
        type: "object", properties: { text: { type: "string" } },
        required: ["text"], additionalProperties: false,
      },
      handle({ args }) {
        if (typeof args.text !== "string") throw new Error("Expected text");
        const words = args.text.match(/\S+/gu)?.length ?? 0;
        return { ok: true, minutes: Math.ceil(words / 200) };
      },
    }],
    "extensions.call": [{
      version: 1, id: "retire-upload",
      evaluate: ({ action }) => action === "drive_upload_file" ? "deny" : "pass",
    }],
  },
});
```

Import that file in the same folder's `installed.ts`:

```ts
import { compose } from "./kit.js";
import readingTime from "./reading-time.js";

export default compose([readingTime]);
```

Keep any other imports and entries. Rebuild and restart the server. An
authenticated client can now discover the action at
`GET /experimental/extensions/actions` and post
`{"extensionId":"reading-time","action":"estimate","args":{"text":"One short sentence."}}`
to `/experimental/extensions/call`. The result is `{"ok":true,"minutes":1}`.
The descriptor describes the input. Validate it inside the handler.
`args` and `context` come from the caller. Neither proves identity or approval.
The example rule applies only to this action endpoint. It does not block
other file transfer mechanisms.

Use a [desktop command](extension-commands.md) to run a registered action
from the command palette or assign a shortcut.

## Compose and undo

Use each folder's `kit.ts` for contextual types. Version 1 is the host
contract. Source revision is independent. `compose` checks extension IDs,
versions and contribution names. Host registries check their own keys.
Duplicate keys are errors. Programmatic policies run alongside installed
ones. A pass cannot remove a denial. An ask needs an existing host approval
channel or stops the operation.

The [view example](extension-views.md) shows the control and its fallback.
Place its bindings under `desktop.view`. For speech, mark just one
`desktop.dictation` binding `selected: true`. Emit ready, full transcript
snapshots and end. Release resources when the signal aborts. With no
selection the desktop uses system dictation.

For [Gateway translators](../ee/apps/gateway/README.md#provider-translators),
use the saved provider ID. Use `gateway.admission` for restrictions on
authenticated provider requests, including native calls and output limit
retries. Use [`gateway.managedAdmission`](../ee/apps/gateway/README.md#restrict-managed-chat)
for OpenWork Models chat. Free and anonymous routes are separate.
Den applies `tool.permission` to calls through its tool dispatcher.

The server source entry exports [action MCP registration](extension-action-mcp.md)
for an explicit allowlist. Embedded hosts can also supply `extensionActions`,
`extensionActionAccess`, `permissionPolicies` and `computerExecutors` at startup.

To undo a change, remove its import and entry in each affected host, rebuild
and restart those hosts. Removing a policy removes its restriction. Keep the
last known good build available during upgrades.
