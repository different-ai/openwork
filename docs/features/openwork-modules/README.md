# OpenWork modules v0.5

**ALPHA · Experimental.** OpenWork extensions are off by default on Cloud and self-hosted deployments. [Check member access](DEV.md#required-access) before activating a connected extension. Native controls work without a grant. Review trusted source only.

| If you want to | Start here |
| --- | --- |
| Run a local example without an account | [Developer quickstart](../../../packages/docs/extensions/overview.mdx) |
| Add a page, persist data and offer chat one read tool | [Build a typed extension](../../../packages/docs/extensions/build.mdx) |
| Use your hosted CLI login and granted models | [Account preview](DEV.md) |
| Install trusted React and a remote service once for Desktop and Web | [Operator guide](../../../packages/docs/extensions/install.mdx) · [Daily brief example](../../../examples/modules/installed/README.md) |
| Invite guests to one app, set item or team permissions, share notes and use an assistant | [Workspace hooks](../../../packages/docs/extensions/workspaces.mdx) · [Meetings example](../../../examples/modules/meetings/README.md) |
| Bind a separate service or implement an operation endpoint | [Service protocol, restrictions and example calls](REMOTE.md) |
| Publish an organization module using the declarative format | [Declarative manifest](#start-with-a-declarative-openworkjson) |

Preview, organization releases and declarative modules use different formats for `openwork.json`. A reviewed TypeScript deployment has a client or server entry and a deployment file. The declarative format below uses slots and actions. Publishing and syncing apply to the declarative format. A connected source preview stays local.

For a trusted internal React app, start with [source composition](SOURCE.md) and [run the example apps](../../../examples/modules/composition/README.md). See the [UI composition rule](../../quality/ui-composition.md) for adding a host path and the [case map](EXPERIMENTS.md) for acceptance tests. The source manifest identifies entry files and requested access. A fixed source deployment pins code at host build time. An organization installation pins an independent bundle in Den.

The rest of this guide covers the existing declarative path. It uses its own schema for native slots, actions and confined local code. OpenWork owns the composer and applies the same action rules to user clicks and agent calls. With no approved modules, the app looks and works as before.

See [Extending the composer and launching independent apps](EXTENDING.md) for editable controls, speech bindings, scoped rewrites, layered previews and the [Workbench](../../../examples/modules/workbench/README.md). The independent [Artifact shelf](../../../examples/modules/artifact-shelf/README.md) adds a note store, a create-only agent operation and a guest reader.

## Request a media source

Installed clients can [request one media source](../../../packages/docs/extensions/install.mdx#ask-for-media-access) from a user action. The existing `openworkModules` rollout applies. A reviewed purpose is not a user grant. The prompt belongs to the host, not to replaceable extension content. Verify a native Mac release with two independently audible apps: select one, confirm only its sound reaches the stream, stop from Control Center, then repeat with Cancel and with the extension disabled. Do not authorize broad display capture as a fallback.

## Guide a Mac permission

An installed client can ask OpenWork to guide someone through Accessibility or Screen Recording for the signed OpenWork Computer Use app. The card watches for the change and closes itself. The extension learns only whether the permission is on and gains no control of the Mac.

![The Accessibility permission card showing OpenWork Computer Use waiting for macOS.](./permission-guide.png)

Captured with simulated macOS responses.

## Offer a floating view

A trusted extension can ask the host to display a component outside the main window. The host chooses whether the surface is available, limits its size and owns the native window. Keep an inline fallback. A surface is a presentation choice, not a background task or a new permission.

```tsx
import { createPortal } from "react-dom"
import { useFloatingSurface } from "@openwork/ui/modules"

function Progress({ percent }: { percent: number }) {
  const panel = useFloatingSurface()
  const content = <div>
    <progress max={100} value={percent} />
    {panel.container && <button onClick={panel.close}>Dock</button>}
  </div>
  if (panel.container) return createPortal(content, panel.container)
  return <>{content}{panel.supported && <button onClick={() =>
    panel.open({ title: "Progress", width: 360, height: 140 })}>Float</button>}</>
}
```

Call `open` from a user action. It returns false if unavailable or blocked. Closing the panel returns the component to its inline view; unmounting the owner closes the panel. Keep the owner mounted for as long as the surface should be available. Provide a drag region around noninteractive content and keep buttons outside it. Never display private information by default.

On macOS Desktop, up to three local panels can float at once. The host bounds each to 200–640 points wide and 48–480 points tall. The panel has no preload, Node access, navigation or nested pop-ups. Only a local React portal is accepted. Other hosts can omit the capability.

![A floating export progress view with a Dock button](activity-panel.png)

## Try Quiet from a local JSON file

Quiet can hide successful text reads from grouped chat activity. The native tool group still shows errors, approvals, unfinished reads and images. This path is for a signed-out local development workspace. It needs neither Den nor a client bundle. It does not change organization installs or permissions.

From a source checkout with the [development dependencies](../../../packages/docs/extensions/overview.mdx) installed, use a fresh browser profile and a new local server. Keep the file outside the app's source and public directories so the dev server will not reload the page when you save.

```sh
pnpm --dir evals install --frozen-lockfile
file="$(mktemp -d)/quiet.json"
cp examples/modules/composition/quiet.json "$file"
echo "$file"
OPENWORK_UI_DATA="$file" VITE_OPENWORK_MODULES_DEV=1 \
  OPENWORK_DEV_HEADLESS_WEB_DEN_PROXY=0 VITE_DEN_API_BASE_URL=/api/den \
  pnpm world up dev-app-web --place local --detach
```

Open the printed web URL. In a chat with a completed file read, expand the work and start a draft. Leave the editor focused. In a second terminal, edit the printed file. The active window checks it about once a second.

1. The [example](../../../examples/modules/composition/quiet.json) starts at revision 1 with `hideSuccessfulReads`.
2. Change `tools.group.results` to `all` and set `revision` to 2. Save both together. The read returns.
3. Restore `hideSuccessfulReads` at revision 3. To withdraw the contribution entirely, replace the file with `{"format":1,"revision":4,"release":null}`.

Use a higher positive integer for every change, including a rollback. A missing file, invalid data, a repeated revision or a late update leaves the last accepted setting in place. A new server starts from the file on disk. Format 1 accepts only the Quiet ID, a three-part numeric version and the one setting shown in the example. Extra keys, code, permissions and unknown values are rejected.

In **Customize app**, choose **Restore OpenWork** under **Control ownership** and apply the change to pin all reads in this workspace. Choose **Automatic** to follow a sole active offer again. If the separate [TypeScript example](../../../examples/modules/composition/quiet/tools.ts) also offers the setting, Automatic keeps the native value until you select an owner. Only the TypeScript example supplies the retry action.

With the local server URL and token [configured for the CLI](#preview-from-an-agent), run `node packages/cli/bin/openwork.mjs inspect ui --path tools.group --json`. Look for `props.results` and `owners.results` on `tools.group`. The owner is `data:quiet/reads` for the JSON file or `openwork` for the native default. The `uiData` field reports the accepted revision and request even when a saved choice wins. Use `?openwork-ui=native` for a recovery window. Stop the local server with `pnpm world down dev-app-web`.

## Start with a declarative `openwork.json`

This client-only module adds an **Outline** button to the composer. It inserts editable text. It does not send a message or need a module backend.

```json
{
  "id": "writing-desk",
  "name": "Writing Desk",
  "version": "0.5.0",
  "reason": "Add an editable outline to the composer.",
  "permissions": ["composer.insert"],
  "surfaces": { "composer": { "buttons": ["outline"] } },
  "actions": [
    { "id": "outline", "title": "Outline", "kind": "insert", "text": "Draft an outline with three sections." }
  ]
}
```

Other native selectors:

| Selector | Example | Permission |
| --- | --- | --- |
| `surfaces.composer.placeholder` / `tone` | Set a hint or choose `plain`, `accent`, or `muted`. | `composer.style` |
| `modifications` | Set `"composer.button.send": { "showLabel": true }` or `"artifacts.search": { "placeholder": "Find a project" }`. The original controls keep their native actions. | `composer.style` or `artifacts.style` |
| `placements` | Put an action `before`, `after` or in place of (`replace`) `composer.button.voice`, `composer.button.send` or `artifacts.search`. | `composer.style` for adjacent actions, `composer.replace` for replacements, or `artifacts.style` for search |
| `surfaces.artifacts` | `{ "layout": "list", "sort": "title" }`; a `layout` action can switch grid/list. | `artifacts.style` |
| `surfaces.library` | `{ "title": "Writing", "composer": true, "buttons": ["count"] }`; reuse the native composer with the draft action below. | `library.add`, plus the action's permissions |

Use lowercase slug IDs for modules and actions. Manifests are strict: unknown fields, missing action references and invalid permission combinations are rejected. Selectors are stable names owned by the host. A replacement changes the visible control. Existing keyboard shortcuts, stop controls, attachment handling and chat submission stay with OpenWork.

## Compose a module in TypeScript

The [Local notes example](../../../examples/modules/local-notes/module.ts) shows the authoring API. `defineModule` copies the description, applies edits in order, then validates the result. The output is plain JSON. You can also edit it directly. A module can contribute to all three surfaces at once.

```ts
import { defineModule, select, ui } from "@openwork/types/modules"

const module = defineModule({
  id: "notes", name: "Notes", version: "1", reason: "Work with notes on this computer.",
  permissions: ["composer.read", "composer.style", "composer.replace", "library.add", "artifacts.style"],
  actions: [{ id: "count", title: "Count characters", kind: "local",
    input: "draft", code: "return String(input.text.length)" }],
},
  select("composer.button.voice").replace("count"),
  select("composer.button.send").modify({ showLabel: true }),
  select("artifacts.search").modify({ placeholder: "Find a saved note" }),
  ui.library.append({ title: "Notes", composer: true, buttons: ["count"] }),
  ui.artifacts.modify({ layout: "grid", sort: "recent" }),
)
```

`ui.composer.modify` adjusts the native placeholder or tone. `ui.composer.append` takes one or more action IDs. `select(target).before`, `.after` and `.replace` each take an action ID. Multiple modules can contribute adjacent buttons in their existing order. Use `.modify` to keep the native control and change a supported property. One module cannot both modify and replace the same control.

Call `ui.library.append` once per section (up to eight), or set `surfaces.library` to a section or array of sections. Each composer has its own editable draft. Enter or Send invokes the first listed `local` or `run` action with `input: "draft"`. Set `submit` to another draft button's ID to choose it explicitly. An action that sends a chat message belongs in the chat composer.

### Upgrading modules that share a control

Older versions used the first approved module for each exclusive setting. OpenWork now applies a setting when exactly one approved module offers it. When several compete, the built-in control stays available and no module runs the conflicting action. This applies to composer settings, views, selection rewrites, local dictation providers, Artifacts presentation and search, and each replacement slot. Other buttons and Library sections stay in place.

Run `openwork inspect ui --path composer` or `openwork inspect ui --path artifacts` to check `registryChoices`. Each entry lists the candidates, the selected owner and whether there is a conflict. To keep a particular customization, leave that setting in one module. OpenWork does not convert the old list order into a saved preference. The newest accepted local preview for that setting still takes priority in its window. Discarding it restores the previous preview or the installed result. The separate `choices` list contains the typed properties that support saved owner decisions.

## Preview from an agent

In an enabled workspace use the agent's app context to discover the following actions. For offline development use a signed-out Vite development renderer with `VITE_OPENWORK_MODULES_DEV=1` and an isolated server on `127.0.0.1` with `OPENWORK_DEV_MODE=1`, `OPENWORK_REMOTE_ACCESS=0` and the same development opt-in. The [connected CLI](DEV.md) also requires a verified member grant. The preview is scoped to the current workspace and window. It expires on reload, workspace change, or a change of registry revision.

In a local OpenWork environment that already supplies `OPENWORK_SERVER_URL` (a numeric loopback origin) and `OPENWORK_SERVER_TOKEN`, `openwork dev ./my-module --preview` sends a client proposal to the local window on each validated change. The person reviews it there. `--once` stops after one proposal. A pending review or ambiguous error stops the watcher; check the window before restarting. `--preview` and `--sync` are mutually exclusive. A hosted module needs a test organization.

1. Run `openwork dev ./my-module --once --json` and read `manifest`. For a client module this is the full editable source.
2. Use `openwork_query` with `modules.inspect` and `{ includeSchema: true }` for the client JSON Schema, permission rules, targets and current source. Send `{ manifest }` to `modules.preview` using `openwork_execute`. Only the person can accept the proposal. The preview is temporary and stays in the window. No publication is required.
3. `library.open` and `artifacts.open` navigate to native pages when available. On Artifacts, query `artifacts.list`, filter with `artifacts.filter({ text })`, and open a listed item with `artifacts.select({ id })`. These work without an installed module when the feature is enabled.
4. Read the live actions on that surface. Pass the complete `module.<id>.<action>.<surface>.<instance>` ID back to `openwork_execute` with the declared arguments. The provider field identifies the module. Actions that ask to share a draft or send a message report `confirmation: "always"`. Only the person can answer. Rediscover actions after edits or navigation.
5. To edit a preview, change its source and propose it again. To try a local edit of an approved, installed client module, copy its entry from `modules.inspect`, remove the `hosting` field, and propose `{ manifest, installedRevision: revision }`. The current version stays active until the person accepts. `modules.discard` with `moduleId` removes that layer and restores the installed version. Omit the ID to discard all layers. Publishing to the organization is a separate step.

## Choose where an action runs

- **Client only:** use `insert`, `send`, `layout`, or `local` actions without `server` or `remote`. `send` needs `composer.send` and confirmation of the exact message. A `local` program runs confined JavaScript in a disposable Web Worker. It receives `input.action` and `input.text`, has no host tools, and returns a string. No module code gets DOM access.
- **Develop locally, run in Den:** for a `run` action, map its ID in `server`, e.g. `"server": { "who-am-i": { "file": "./run.js" } }`. The CLI reads the local file and publishes its contents as a function body, not as a package. Den executes it in a bounded sandbox. `openwork dev` is a watcher/validator, not a local execution host.
- **Host independently:** expose a tool through an authorized connection. In place of `server`, use `"remote": { "connectionId": "<connection-id>", "tool": "<tool-name>" }` and request `connections.call`. Den uses that explicit binding and the invoking member's connector access. A manifest cannot supply an arbitrary endpoint URL or credentials. Operate the worker and connection separately; removing a module does not shut down its worker.

For the sandbox example, declare `users.me` in `permissions` and add `{ "id": "who-am-i", "title": "Who am I?", "kind": "run", "input": "none", "result": "show" }` to `actions`. Reference `who-am-i` from a native button list. Then put this in `run.js`:

```js
const me = await tools.users.me({})
return JSON.stringify(me)
```

The function receives `input.text` and `input.action`. Reuse Den's built-in primitives instead of handling credentials or recreating access checks:

| Primitive | Manifest requirement |
| --- | --- |
| `tools.users.me({})` | `users.me`; current member, not a user selected by the module |
| `tools.computers.list({})` / `tools.agents.list({})` | `computers.list` / `agents.list`; visibility is scoped to the member. Personal Agents requires Cloud and its own feature grant. |
| `tools.models.list({})` | `models.list` and an explicit `models` list. Returns `{ models: [{ id, name, protocol }] }` for exact aliases in both the list and the member's catalog, in manifest order. This permission alone cannot run inference. |
| `tools.models.request({ model, operation: "chat/completions", body: { messages } })` | `models.request` and a `gwm_…` alias in `models`; returns provider JSON |
| `tools.connections.call({ connectionId, tool, args })` | `connections.call` and that binding in `connections`; existing connector policy still applies |

Return a string for the host to show or insert. `input: "draft"` requires `composer.read`. `result: "insert"` requires `composer.insert`. A program receives the reviewed draft, and its result can be read by the caller. A result never sends a message automatically. Remote workers receive the input and the results of any primitives they invoke. Treat that as disclosure to the worker.

To find a Gateway alias, use the `alias` field in `openwork models check --org my-test-org --json`. The [Studio example](../../../examples/modules/studio/README.md) selects from its reviewed list at run time. Every inference request checks access again, using the calling member's Gateway key, allowed model group, usage limits and usage ledger. Supported requests are bounded, non-streaming JSON. Operations include chat completions, responses, embeddings, Anthropic messages and Google generateContent, subject to the Gateway and upstream model. A module cannot override provider routing or supply credentials. Multipart uploads, binary results and streaming are outside this contract.

Connector primitives accept read-only tools. A blocked tool stays blocked. On Cloud, an `ask` rule creates a one-time request in chat. An allow applies to that member, revision, action, input, account, tool, schema and arguments. Changing the registry or switching Modules off invalidates old requests. The worker transport itself requires permission up front and cannot consume a chat approval.

Run the action again with the same input after review. If a later read needs review, Den keeps the earlier connector results encrypted for up to five minutes in its shared cache (in memory on a single server without Redis). The next run rechecks access to each completed read and uses its result once instead of calling the tool again. On expiry or loss of the checkpoint, expect a fresh review. Keep reads that need approval before paid model calls: after a model request, connectors must already be allowed. Local computations and worker steps can run again.

## Develop, publish, review, remove

Use the existing signed-in CLI context for a test organization. Publishing, reading full source and removing modules require an owner or administrator with `agent_permissions.manage`. Backend runs use the caller's own membership and permissions.

```sh
openwork dev ./my-module --once       # expand and validate locally
openwork dev ./my-module              # watch locally; --sync explicitly writes to the selected org
openwork dev ./my-module --preview    # review each change in the local app
openwork dev ./my-module --sync --org my-test-org
openwork publish ./my-module --dry-run
openwork publish ./my-module
openwork modules list
openwork modules show writing-desk
openwork modules source writing-desk --json
openwork modules run writing-desk who-am-i  # after adding the backend action
openwork modules remove writing-desk
```

Relevant commands support `--json`; reserve `publish --force` for intentional noninteractive confirmation. Double-check the CLI's org before using `--sync`, publishing, or removing. Changes use revision checks; if another admin updates the set, reread it before retrying rather than overwriting their change.

Publishing installs the module for the org. Each member reviews the reason, permissions, model aliases and tool bindings on their device. This decision governs the app's contributions and expires on registry revision changes. Signed-in CLI and HTTP callers can explicitly run hosted actions with their own input and rights. The backend checks membership, revision, flag and grants independently. The member projection includes client source and permitted connection/tool pairs. It omits sandbox code and the private worker routing definition.

## Rollout and rollback

**Flag:** `openworkModules` ("OpenWork modules"), category `connect`, owner `benjaminshafii`, added `2026-12-27` (`since: 2026-12`). Default **off** on both `cloud` and `self_hosted`. Definition: [`packages/features/src/flags/openwork-modules.ts`](../../../packages/features/src/flags/openwork-modules.ts). All module surfaces share this flag. The composition runtime and native controls work independently of it.

Den rechecks positive decisions against the primary database for signed-in settings and module discovery. Publication, source access, changes, removal and execution also require the relevant current permissions. The app refreshes the registry every ten seconds while active. A dashboard with a pinned release verifies access before import, every 30 seconds while active and on window focus or reconnection. Failure restores the native UI. Existing grants for models, agents and local speech remain separate requirements.

1. In `/admin`, enable it for an internal test org first. Use a member override for narrower testing. Try the stock app before approval, a native insert after approval, a member-scoped backend run, then removal and kill. For self-hosted installs, account for `config.features.openworkModules`: its operator lock outranks member, org, and deployment defaults.
2. Add org overrides one at a time, then consider the deployment-wide setting. Watch feature usage and module route errors, especially stale revisions, permission denials, and sandbox/connector failures. Check that removal or re-review withdraws agent controls as well as buttons.
3. To stop rollout, use **Turn off everywhere** in the deployment's Features page. The kill switch wins over operator, member, and org settings; operate it on each affected deployment. The intended fallback is the stock composer and mic, artifact presentation, and Library, with no module controls or new module runs. Flag-off, missing eligibility, or unavailable Den must not be treated as approval. Turning the flag off does not delete installed manifests or undo an external operation already accepted by a remote tool. Before restoring, verify in-flight handling and review the installed revisions.

Keep the default off during internal testing. The [connected preview checks](DEV.md#reproduce-the-checks) use synthetic sign-ins. The [managed app proof](../../../evals/proofs/module-source-managed.proof.test.ts) exercises the feature switch with local services. Neither check changes live flags.
