# Compose a reviewed OpenWork app

**ALPHA · Experimental.** [OpenWork extensions](README.md) are off by default. [Developer quickstart](../../../packages/docs/extensions/overview.mdx)

[Run with your CLI account](DEV.md) · [Import typed server functions](FUNCTIONS.md) · [Run Office and Field Sales](../../../examples/modules/composition/README.md) · [Browse the public types](../../../packages/ui/src/react/modules/contract.ts) · [Check the cases](EXPERIMENTS.md)

An administrator builds a release containing a set of named apps. Each app selects client packages, versions and default choices. A person can switch apps and adjust their own workspace view. The same server authenticates the member and checks each operation.

**Trust boundary.** Install only organization-reviewed code. A native component executes in the OpenWork page and can access that page's runtime and storage. The server entry executes in the operator's Node process. A digest checks that the code matches the reviewed artifact. It gives no isolation or proof that a reviewer is authorized. Restrict the build and release settings to trusted operators. Use the [declarative path](README.md) for supported confined actions or host independent clients separately.

## Start with two files

Keep the original app, tests, components and entry point. Add an `openwork.json` beside them.

```json
{
  "name": "Recorder",
  "client": "./openwork.tsx"
}
```

The [strict schema](../../../packages/module-host/source/build.mjs) also accepts an explicit `id`, `version`, `server` and `permissions`. The id defaults to a lowercase slug and the version to `1.0.0`. At least one entry is required. These are deployment inputs. The older, declarative manifests use a separate schema.

Write `openwork.tsx` with ordinary named exports. The host maps these public targets to the native shell.

```tsx
import type { ClientExports, UIState } from "@openwork/ui/modules"
import App from "./App"
import { Mic } from "lucide-react"

function Status() {
  return <span role="status">Microphone on</span>
}

export function sidebar({ session }: UIState) {
  return {
    top: [
      { id: "start", label: "Start dictation", href: "@start", icon: Mic },
      session.recording && { id: "recording", label: "Microphone on", render: Status },
    ],
  } as const
}

export const content = { "@start": App } satisfies ClientExports["content"]
```

The host scopes `@start` by workspace, app id and version, package, feature and page. An id collision between two packages is harmless. Give changing entries stable IDs. The host derives an ID for a simple link or view and rejects duplicates within a feature. The top area accepts a single entry, an array, an action or a component. Use `href` for a scoped page, a root-relative path or an HTTPS address. A function can return `null`. The named exports form a feature called `main`.

Functions receive session state and `user.can(importedFunction)` or `user.can("operation@1")`. That check reflects discovery for the declared package. A specific record can still be denied when the server checks the request. Keep contribution functions pure. The preview calls them again. Use a component for hooks and private state.

The [Daybook adapter](../../../examples/modules/composition/daybook/openwork.tsx) wraps an existing HTML application with a shared controller and a React boundary. It uses Shadow DOM to scope styles and reports capture state. The [Whisper Web overlay](../../../examples/modules/whisper-web/openwork.tsx) imports an existing React component directly. It renders a saved transcript and exports a single segment. It has read access to notes and no audio operation.

## Add a child or change a single field

Use `pnpm ui:path` from the checkout to list public roots. Drill into any branch with `pnpm ui:path settings.providers.row` or produce a working starting point with `pnpm ui:path settings.providers.row.usage --example after`. Use `--json` for the contract and source locations. The [composition rule](../../quality/ui-composition.md) describes the host side.

This example has three independently reversible features. The first shows the host's member quota and leaves the provider name, plan and Manage action in place. The second changes the normal Send label. The third wraps only the heading. Editing the signature of a feature requires a new approved build. Turning it on or off is a workspace preference.

```tsx
import type { ClientFeatures } from "@openwork/ui/modules"

export default {
  quota: {
    title: "My quota",
    ui: {
      settings: {
        providers: {
          row: {
            usage: {
              after: [{ id: "remaining", render: ({ quota }) => quota ?? null }],
            },
          },
        },
      },
    },
  },
  submit: {
    title: "Send label",
    when: state => !state.recording,
    ui: { composer: { submit: { label: "Send update" } } },
  },
  heading: {
    ui: {
      settings: {
        providers: {
          heading: { wrap: ({ children }) => <header>{children}</header> },
        },
      },
    },
  },
} satisfies ClientFeatures
```

The quota child is available for eligible Gateway connections. Settings checks the signed-in member, organization and provider catalog before reading that member's limits. It matches the connection ID, displays the lowest remaining quota and period, and marks partial reports. Missing, ambiguous or expired data stays unknown. It never infers spending from a shared model name.

An insertion has a stable lowercase `id`, a React `render` function and optional `when` and `order`. Use `before` or `after` arrays. A wrapper receives `children`. A replacement receives `native` and declared public values. Layouts expose React slots. For example, the following feature places navigation after the main content while leaving state and commands with the host.

```tsx
import type { ClientFeatures } from "@openwork/ui/modules"

export default {
  layout: {
    ui: {
      app: {
        layout: {
          render: ({ mobile, native, slots }) =>
            mobile ? native : <>{slots.main}{slots.navigation}</>,
        },
      },
    },
  },
} satisfies ClientFeatures
```

[Atelier](../../../examples/modules/composition/atelier/workspace.tsx) supplies one feature for the workspace frame, one for its navigation child and one for a Library label. Each can be restored separately. The [browser test](../../../evals/proofs/module-atelier.proof.test.ts) also installs a test-only blank renderer. The native workspace comes back automatically with an unsent draft and the Library change.

Keep required slots mounted exactly once. The host falls back when a required slot fails its committed mount check. Replacing a parent can remount its descendants. Keep durable state above the layout and prefer a field edit or a sibling addition for a small change. The host defers structural layout changes during recording and protected edits.

A condition can gate a whole feature, branch or item. Export a root function to derive a branch from `UIState`. Use `user.can` there for service discovery. In the primary app, reviewed parts can call `usePrimitives()` for the host Button and Badge and `useModuleServices()` for their own source's `discover` and `call` methods. Start service requests from a mounted component, respect cancellation and handle authorization failure. The host rechecks the workspace and grants. These hooks assume the host supplies those bindings. The dashboard has its own release and supplies no primary-app service broker.

A custom renderer can mark a single visible root with `usePartRef()`. The inspector can then measure visibility and document order without a wrapper. A component can omit the ref. Its measured visibility can remain unknown.

```tsx
import { usePartRef, type ClientFeatures } from "@openwork/ui/modules"

function Hint() {
  const marker = usePartRef()
  return <p ref={marker}>Choose a connection to view its limits.</p>
}

export default {
  hint: { ui: { settings: { providers: { heading: {
    after: [{ id: "about", render: Hint }],
  } } } } },
} satisfies ClientFeatures
```

`pnpm ui:examples` checks all generated author examples and editable source packages against the SDK. A generated example documents the available edits. The [team deployment](../../../examples/modules/composition/teams/README.md) combines multiple packages and a live session frame.

## Own only the change

For a single edit, export `const composer = { microphone: { icon: "waveform" } }`. A component can also be the microphone. For separately reversible changes, use a default export keyed by feature. Files can be grouped or re-exported by feature in any directory.

```ts
import type { ClientFeatures } from "@openwork/ui/modules"
import { Microphone } from "./Microphone"

export default {
  waveform: { title: "Waveform icon", microphone: { icon: "waveform" } },
  brief: {
    title: "Stop after eight seconds",
    microphone: { action: ({ start }) => start({ maxSeconds: 8 }) },
  },
  voice: { title: "Custom button", microphone: { render: Microphone } },
} satisfies ClientFeatures
```

Copy the actual child from a repository checkout with these commands. Choose an unused folder.

```sh
node packages/module-host/source/cli.mjs eject composer.button.voice ./my-mic
node packages/module-host/source/cli.mjs diff ./my-mic
```

Edit `my-mic/Microphone.tsx` and include the folder in an app's modules. The [example](../../../examples/modules/composition/owned/Microphone.tsx) uses the native button and the host's start function. The same CLI copies the actual renderers at `app.layout`, `app.layout.navigation`, `session.frame`, `session.layout`, `settings.providers.row`, `library.toolbar.categories.item`, `library.inventory.entry` and `sidebar.projects.groups.heading`. The provider renderer handles the native and audience layouts. Keep the status and available action slots. Private test IDs and host class overrides stay on the native renderer. The generator also extracts self-contained native callbacks with no private dependencies. Run `pnpm ui:path chat.reply.duration` to check portability, then `node packages/module-host/source/cli.mjs eject chat.reply.duration ./my-duration` to own just the `Renderer.tsx` file for the elapsed time. Other paths support the edits listed by `ui:path`. Guarded submit handlers and data access stay with the host.

```sh
node packages/module-host/source/cli.mjs eject settings.providers.row ./my-row
node packages/module-host/source/cli.mjs eject app.layout.navigation ./my-navigation
node packages/module-host/source/cli.mjs diff ./my-navigation
node packages/module-host/source/cli.mjs upgrade ./my-navigation
node packages/module-host/source/cli.mjs restore ./my-navigation AppNavigation.tsx
```

For any supported edit, generate a package that owns just that change. Choose a supported mode shown by `pnpm ui:path <path>`. For example, to [filter successful reads](../../../examples/modules/composition/quiet/tools.ts) and keep the native tool controls, run the following.

```sh
pnpm ui:path tools.group
node packages/module-host/source/cli.mjs eject tools.group ./my-reads --edit results
node packages/module-host/source/cli.mjs diff ./my-reads
node packages/module-host/source/cli.mjs restore ./my-reads Override.tsx
```

`--edit` creates a typed starter in `Override.tsx`, a `contract.json` describing the field, a client entry and a manifest. The starter for a renderer forwards the native child. It leaves the host implementation private. Edit just the chosen field and install the folder through the ordinary release process. Only the portable targets above supply copies of their real native source when you omit `--edit`.

The baseline in `upstream.json` covers the manifest, client entry and owned files. `diff` reads both local and upstream edits. `upgrade` merges independent changes and leaves files untouched on conflict. Inspect the preview. Resolve locally and use the current `--resolved <acceptLocal>` token for each overlapping file whose local content you intend to keep. A changed input invalidates the token. New permissions require manual review. `restore` returns one file or the whole owned package to its recorded baseline. Successful changes report the backup folder when files were replaced. Rebuild and review the release before using edited files.

The idle child can change its icon, accessible label, start behavior or renderer. OpenWork keeps the composer, draft, shortcut, palette, active recording controls, discard and recovery behavior. A synchronous start action can accept one start per gesture and set a limit of 1 to 30 seconds on a managed recording. Timed starts require a recognizer the host can stop. UI changes and app selection are locked during capture. Trusted code has a responsibility to respect these controls.

## Resolution and inspection

The [resolver](../../../packages/ui/src/react/modules/resolve.ts) sorts packages and features by id. Ordered rows sort by order and stable id. One eligible contribution to a property wins automatically. With multiple eligible owners the native property stays active until the person chooses. An explicit choice of OpenWork pins that property. Deactivating the chosen feature removes that choice. Other properties can keep their owners.

On first load, OpenWork checks the available services before enabling **Customize app** and agent previews. If that lookup fails, you can still review UI changes. A service call always requires authorization.

Choose **Customize app** to preview labels, standard icons, changes, source permissions and ownership. The preview never mounts proposed custom pages or starts actions. **App defaults** reloads the app's published decisions. **Restore OpenWork UI** turns off all source features for this app. Both leave the transcription selection and the existing module registry intact. **Cancel** leaves the running view unchanged.

With a connected loopback client token in `OPENWORK_SERVER_TOKEN` and the origin in `OPENWORK_SERVER_URL`, run the following from the repository root.

```sh
node packages/cli/bin/openwork.mjs inspect surfaces --json
node packages/cli/bin/openwork.mjs inspect ui --json
node packages/cli/bin/openwork.mjs inspect ui --path settings.providers.row.usage --json
```

With more than one window, read the surface list and pass both `--surface "$SURFACE"` and `--epoch "$EPOCH"`. These are temporary addresses. An expired visit or ambiguous choice fails. A path query keeps the public ancestors, the selected subtree, relevant choices, items and preview changes. It keeps the same revision as the full inspection until the app changes.

```sh
node packages/cli/bin/openwork.mjs preview ui --surface "$SURFACE" --epoch "$EPOCH" \
  --revision "$REVISION" --edit '{"feature":"controls/waveform","enabled":true}' --json
```

This command requests a review. Inspect the result in the selected window. Only a person can apply the proposal there. The [CLI reference](../../../packages/cli/README.md) covers targeted local development.

The [example launcher](../../../examples/modules/composition/start.mjs) can also run this query from its own terminal with `--snapshots ./inspections`. Keep the credentials out of screenshots and shell history.

The JSON describes public targets. It includes sidebar entries, registered pages, composer controls, registered Artifacts and Library contributions, selected owners, displaced values, order, conflicts, source paths and the release. `order` describes the published role or item order. `documentOrder` ranks observed elements in this snapshot. Repeated instances share a public path. The host samples up to 32 instances per path. Keyboard focus and CSS positioning can differ from DOM order. `configured` records the composition's eligibility. `mounted` records a live host or child. `visibility` distinguishes visible, hidden and unknown. `visible` is true only when a browser marker confirms visibility. An unmarked mounted component can be unknown. `instances`, bounded observations, native fallbacks and deferred ownership distinguish repeated or protected hosts. `native` in a property means that the value depends on the running host. For `compact` and finite `EditableField` choices, `observations[].nativeProps` also records each instance's original value. Free-form text fields stay private. A button's live label can differ from its default while recording. Component state, editor text, private service responses, credentials and React internals stay out of the tree. Source code is the authority for arbitrary component internals.

Read `modules.ui.inspect` first. Pass the current opaque revision and one edit to the `modules.ui.preview` command. A person applies or cancels in the app. A stale revision fails. The older registry retains its own review and undo actions in `modules.inspect`.

```json
[
  { "feature": "controls/waveform", "enabled": true },
  { "item": "settings.providers.row.usage/team/quota/after/remaining", "enabled": false },
  { "target": "composer.button.voice.icon", "owner": "controls/notebook" },
  { "feature": "owned/voice", "enabled": false },
  { "restore": true }
]
```

Use the exact item ID from inspection. The quota example assumes package `team`. The owner example requires an active notebook feature. Pass `owner: null` for automatic selection. These are separate values for the command's `edit` field.

## Identity and execution

| Layer | Responsibility |
| --- | --- |
| Client SDK | Typed components and [generated server calls](FUNCTIONS.md). Ordinary local helpers stay local. A call identifies a source and requested operation. The selected app has no role in the authorization decision. |
| Deployment binding | The operator pins a release and supplies an endpoint, service token, verified scope, expected member, allowed operations by source and an optional transcription route. The [local broker](../../../apps/server/src/module-services.ts) checks the host token route, current policy, release, inventory, identity, operation and limits. It rejects redirects and returns no binding credentials. |
| Provider | The operator installs a reviewed server package against a fixed input, output and capability contract. A provider can call only its declared and approved dependencies through the host. It uses the original principal and a derived request id. A person invoking the provider cannot register another provider. |
| Gateway | A deployment chooses the [Workbench gateway](../../../examples/modules/workbench/gateway.mjs) with its own example ledger or the [AI Gateway binding](../../../examples/modules/composition/den-gateway.mjs). Both implement `gateway.voice@1`. The second uses the member's Den session to obtain a granted audio alias. AI Gateway applies that member's limits and records usage. |

[Offline development](README.md#preview-from-an-agent) uses a local release, explicit development opt-in and a signed-out workspace. [Account previews](DEV.md#required-access) verify the effective member grant through a private loopback service, including releases with no callable functions. A customer-hosted installation can supply its own authenticated HTTPS operation host. A signed-in installation needs the existing `openworkModules` policy, the matching organization on the approved release and the verified member binding. The [signed-in test](../../../evals/proofs/module-source-managed.proof.test.ts) uses disposable local organization services. It verifies the rejection of a changed principal and a disabled organization feature. A hosted control plane for deploying arbitrary code, multi-tenant execution isolation and workerd are outside this implementation.

The [AI Gateway proof](../../../evals/proofs/module-source-gateway.proof.test.ts) runs the real Den and Gateway services locally. It uses an audio-input Chat Completions route that supports usage accounting, a test upstream and synthetic usage units. The member reaches a one-cent test limit. The second request returns HTTP 429 at the Gateway before any further inference. This keeps the public provider entry unchanged. See the [binding instructions](../../../examples/modules/composition/README.md#run-the-signed-in-ai-gateway-proof) for transport and credential requirements.

The client checks `OPENWORK_UI_RELEASE` and `OPENWORK_UI_DIGEST` at build or Vite startup. The local OpenWork server receives `OPENWORK_UI_SERVICES` privately. Rebuild and restart to change trusted source. Keep the previous approved release for rollback. Same-origin tabs coordinate preference writes and recording through Web Locks. When durable storage or locks are unavailable, changes can be limited to one tab. Per-device choices are scoped to organization, verified identity, workspace, app version, defaults and source digests. A changed release requires renewed composer service selection. An unrelated UI edit preserves an active form. Switching app unmounts the previous page, aborts pending requests, and rejects stale results. A completed write can still exist on the server. For writes, keep one logical request ID for the user's intent. The SDK accepts it as the fourth argument to `call`, after an optional abort signal. The Sales example checks the receipt before retrying a lost reply. Keep the same operation and input and check access again. See [provider recovery](../../../packages/module-host/README.md) for generation checks, reconciliation and bounded safe retries. An uncertain effect can retain a reservation. Cancellation cannot undo accepted work.

## The signed-in dashboard

The [dashboard example](../../../examples/modules/composition/dashboard-demo.json) uses the same client contract. Change the demo organization ID to the approved organization in a private deployment file. Review the source and build a separate release with the [source CLI](../../../packages/module-host/source/cli.mjs). Point the Den web build at its directory in `OPENWORK_DASHBOARD_RELEASE`, set `OPENWORK_DASHBOARD_DIGEST` to the approved digest and `OPENWORK_DASHBOARD_APP` to the selected app ID. Omit all three to build the default dashboard.

Only client code is staged for Next. The provider checks the active organization, matching member and signed-in user, the existing Modules feature and switching state before importing the selected app. It falls back to the native shell during a switch, on a failed load and when approval is absent. Selecting `?openwork-ui=native` bypasses the current release, including after same-page navigation. The dashboard uses the operator's published decisions. The primary app's review dialog, per-workspace choices and local control mailbox do not run there. Treat all code in a deployment's browser assets as potentially readable. Never include secrets.

## Office and Field Sales

These screenshots show the [two app configurations](../../../examples/modules/composition/teams.json) in the same local OpenWork build. The [browser test](../../../evals/proofs/module-teams.proof.test.ts) uses a test seller and sample visits.

| What to check | Full-size capture |
| --- | --- |
| The standalone recorder appears inside Office. Starting a clip shows a sidebar indicator and leaves Stop available. | [Daybook recording](../../../.github/pr-assets/modules/recording.png) |
| Two extensions request the Send label. Choosing an owner leaves the icon and sidebar contributions in place. | [Field Sales control ownership](../../../.github/pr-assets/modules/ownership.png) |
| Office reads the report submitted in Field Sales. The seller still lacks approval rights. | [Visit awaiting a reviewer](../../../.github/pr-assets/modules/report.png) |

## Product checks

The review uses the native controls and one action per gesture (DESIGN P5 and S6), discloses requested access and keeps unrelated drafts in place (P9 and P11). A failed entry is identified without displaying its private exception (C6). Browser proofs capture the active UI and transitions (P10). The [local proof](../../../evals/proofs/module-source.proof.test.ts) and [organization proof](../../../evals/proofs/module-source-managed.proof.test.ts) are the executable checks.
