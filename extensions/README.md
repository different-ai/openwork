# Editable OpenWork extensions

Start with an OpenWork source checkout, Node 24, Git and the workspace
dependencies. Use a clean working branch with development watchers stopped.
A source change can run application code as soon as a watcher reloads it.
Keep [host code](../docs/extension-source.md) and credentials separate.

## Find a place to make a change

`pnpm extensions points` reads the four host kits. Filter by host, a
substring of a point or source ID, then optionally the kind:

```sh
pnpm extensions points all text-only
pnpm extensions points gateway retry policy
```

The first command finds the composer control, input restrictions and server policy.
Use the returned `type` as a TypeScript alias next to the host's `kit.ts`
with `import { defineExtension } from "./kit.js"`. Use an example ID and
revision with `pnpm extensions read`. The same read-only lookup is available
to agents as `extension_points({host?, kind?, query?})`.

Discovery reads source in this checkout, not a running deployment. It parses
literal kit declarations and `export default defineExtension(...)` modules
without evaluating their imports. `installed` includes disabled copies.
Computed or unrecognized declarations appear under `unresolved` for the
selected hosts. Inspect them manually. This is not a typecheck.

## Try an extension

```sh
pnpm extensions list
pnpm extensions read text-only 2
pnpm extensions preview text-only 2
```

Read the patch for each host. Use the `review` value printed by that preview:

```sh
pnpm extensions apply text-only 2 <review>
```

This copies two modules into the checkout and updates the import lists
and `extensions/installed.json`. Rebuild and restart the server and app.
The plus menu disappears. Revision 2 also stops the picker shortcut, file
pastes and drops before they reach the draft. Text paste still works.
The server rejects inbox uploads and recognized
file and image parts on the engine proxy. The control alone cannot enforce
that rule. Other transfer paths such as shell commands are separate.

| Recipe | Revision | Effect |
| --- | --- | --- |
| `text-only` | 1, 2 | Hide the plus menu and restrict uploads. Revision 2 also restricts adding files to a draft. |
| `direct-picker` | 1 | Open the file chooser from one button. Disable `text-only` first. |
| `reading-time` | 1, 2 | Expose an authenticated `estimate` action. Revision 2 also returns the word count. |
| `studio-hours` | 1, 2 | Add [one server action and a desktop command](../docs/extension-commands.md). Revision 2 also claims Command+Option+Shift+U on macOS or Ctrl+Alt+Shift+U elsewhere while the workspace is connected, even with another app in front. |
| `review-edits` | 1 | Require [host approval](../docs/extension-source.md#require-confirmation-for-selected-writes) for file edits and refuse skill changes. Set up an approval client before enabling. |
| `sealed-environment` | 1 | Remove [Environment](../docs/extension-settings.md) from Settings and block its seven server routes. Account stays reachable. |
| `no-retry` | 1 | Refuse automatic output cap retries on provider Gateway routes. |
| `stable-models` | 1 | Hide and block provider model IDs starting with `experimental-` for API keys, including copied aliases and Smart candidates. Member keys keep their granted models. |
| `local-smart` | 1 | [Choose a model locally](../ee/apps/gateway/README.md#choose-a-smart-route-locally) using text length and the presence of tools. Set the organization, existing router and two upstream model IDs before deploying. |
| `provider-only` | 1 | Deny managed OpenWork Models chat on `POST /api/v1/chat/completions` for all organizations on this Gateway. Provider grants still apply on the provider routes. This rule does not cover anonymous or Free requests, listings or connection tests. |
| `confirm-writes` | 1 | Ask on Den tool calls without a read-only hint or with a destructive hint. Hints cannot establish that a tool is safe. |
| `short-audio` | 1 | [Dictate into a draft](../docs/extension-transcription.md) with a separate desktop decision for each upload. Configure the placeholder targets before rebuilding. |

### Configure a recording target

Review and apply `short-audio` revision 1 with watchers stopped. It selects
the desktop microphone adapter and copies two target definitions. The example
IDs and origins are placeholders. In `apps/server/src/mods/mod-short-audio.ts`
and `ee/apps/gateway/src/mods/mod-short-audio.ts` set the same organization,
saved custom provider, dedicated model, revision and fixed fee in micro-USD.
Set the three origins in the server copy. Keep credentials in the saved provider.
Check the member's grant and rebuild the Gateway, server and desktop.
The example fee is $0.02 per clip. The desktop sends words to the draft only
after the person approves sending the audio and the Gateway confirms the fee.
Disable `short-audio` and rebuild all three to return to system dictation.

## Edit, upgrade and undo

Install `reading-time` revision 1. Change `wordsPerMinute` in
`apps/server/src/mods/mod-reading-time.ts`. Run `pnpm extensions preview reading-time 2`.
This uses `git merge-file` with the edited copy, the pinned original and
revision 2. It keeps your edit. If you changed the same lines, inspect the
conflict and reconcile your copy before trying again. A changed base or
conflict stops the write. Review each operation separately.

| Goal | Preview | Apply after review |
| --- | --- | --- |
| Upgrade | `pnpm extensions preview reading-time 2` | `pnpm extensions apply reading-time 2 <review>` |
| Roll back | `pnpm extensions preview reading-time 1` | `pnpm extensions apply reading-time 1 <review>` |
| Stop loading | `pnpm extensions preview text-only disable` | `pnpm extensions apply text-only disable <review>` |
| Load again | `pnpm extensions preview text-only enable` | `pnpm extensions apply text-only enable <review>` |

Disabling removes the imports and keeps the files. TypeScript can still
check those files. Keep installed modules, the import lists and the lock
file together in version control. The tool refuses to overwrite manually
changed import lists. Pick one way of managing those lists in a checkout.
Writes are serialized and restored on ordinary write failures. After a
crash inspect the diff and restore the last reviewed version before
removing a leftover empty `extensions/.source-lock` directory.

## Write your own

Put `server.ts.txt`, `desktop.ts.txt`, `den.ts.txt` or `gateway.ts.txt`
under `extensions/recipes/<id>/<number>/`. Use a lowercase ID, hyphens
and digits. Start with revision 1, then add new numbered folders. Keep
the existing folders intact. Use `exclusive.json` to declare exclusive
slots such as `["desktop.view:composer.attach"]`. Host registries also
validate names and duplicates at startup. The preview never executes the
source and cannot check its behavior. Run typechecks and host tests.

For a local module without an upstream, pass a JSON object such as
`{"server":"<complete TypeScript source>"}` on stdin to
`pnpm extensions preview my-extension source` and then to
`pnpm extensions apply my-extension source <review>`. Use the same form
to propose edits to an installed module. Existing host sets are fixed.
Keep custom revisions in Git.

## Agent access

Launch `node apps/server/scripts/extension-source-mcp.mjs` from this
checkout as a local stdio MCP server. Give it only to clients trusted
to read the installed source. `extension_list` shows revisions and edited
copies. `extension_read` takes `{id, revision?}`. `extension_preview`
takes `{id, revision}`, `{id, enabled}` or `{id, source}`. Its result
includes changes by file, the proposed source, conflicts and a review digest.

For a write, the operator inspects the diff and launches a fresh process
with `--approve <review>`. Only that process exposes `extension_apply`.
It accepts the same arguments as the preview. The host recomputes the
change, checks the startup digest and accepts one matching write. The
digest identifies the change. Control of process startup grants permission.
Never let the calling model set its own startup options.

Rebuild the affected hosts before use. The separate
[runtime MCP adapter](../docs/extension-action-mcp.md) runs selected actions
through the authenticated server. It has no source editing tools.

## Composer evidence

| Default | Text only |
| --- | --- |
| ![Plus menu](../docs/evidence/recipe-default.png) | ![No attachment control](../docs/evidence/recipe-text-only.png) |
| **Direct picker** | **After disabling** |
| ![Add file button](../docs/evidence/recipe-picker.png) | ![Original menu and draft](../docs/evidence/recipe-restored.png) |
