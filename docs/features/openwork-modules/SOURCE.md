# Compose a reviewed OpenWork app

[Run Office and Field Sales](../../../examples/modules/composition/README.md) · [Browse the public types](../../../packages/ui/src/react/modules/contract.ts) · [Check the cases](EXPERIMENTS.md)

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
      { label: "Start dictation", href: "@start", icon: Mic },
      session.recording && { label: "Microphone on", render: Status },
    ],
  } as const
}

export const content = { "@start": App } satisfies ClientExports["content"]
```

The host scopes `@start` by workspace, app id and version, package, feature and page. An id collision between two packages is harmless. Use stable item ids in lists that change order. The top area accepts a single entry, an array, an action or a component. Use `href` for a scoped page, a root-relative path or an HTTPS address. A function can return `null`. The named exports form a feature called `main`.

Functions receive session state and `user.can("operation@1")`. That check reflects discovery for the declared package. A specific record can still be denied when the server checks the request. Keep contribution functions pure. The preview calls them again. Use a component for hooks and private state.

The [Daybook adapter](../../../examples/modules/composition/daybook/openwork.tsx) wraps an existing HTML application with a shared controller and a React boundary. It uses Shadow DOM to scope styles and reports capture state. The [Whisper Web overlay](../../../examples/modules/whisper-web/openwork.tsx) imports an existing React component directly. It renders a saved transcript and exports a single segment. It has read access to notes and no audio operation.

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

Edit `my-mic/Microphone.tsx` and include the folder in an app's modules. The [example](../../../examples/modules/composition/owned/Microphone.tsx) uses the native button and the host's start function. The diff compares the owned file and the latest upstream child against `upstream.json`. It reports the changed span for each. Resolve upstream edits in the owned source and review the new release. The tool leaves the files untouched. This version supports ejection of the microphone child.

The idle child can change its icon, accessible label, start behavior or renderer. OpenWork keeps the composer, draft, shortcut, palette, active recording controls, discard and recovery behavior. A synchronous start action can accept one start per gesture and set a limit of 1 to 30 seconds on a managed recording. Timed starts require a recognizer the host can stop. UI changes and app selection are locked during capture. Trusted code has a responsibility to respect these controls.

## Resolution and inspection

The [resolver](../../../packages/ui/src/react/modules/resolve.ts) sorts packages and features by id. Ordered rows sort by order and stable id. One eligible contribution to a property wins automatically. With multiple eligible owners the native property stays active until the person chooses. An explicit choice of OpenWork pins that property. Deactivating the chosen feature removes that choice. Other properties can keep their owners.

On first load, OpenWork checks the available services before enabling **Customize app** and agent previews. If that lookup fails, you can still review UI changes. A service call always requires authorization.

Choose **Customize app** to preview labels, standard icons, changes, source permissions and ownership. The preview never mounts proposed custom pages or starts actions. **App defaults** reloads the app's published decisions. **Restore OpenWork UI** turns off all source features for this app. Both leave the transcription selection and the existing module registry intact. **Cancel** leaves the running view unchanged.

With a connected loopback client token in `OPENWORK_SERVER_TOKEN` and the origin in `OPENWORK_SERVER_URL`, run the following from the repository root.

```sh
node packages/cli/bin/openwork.mjs inspect ui --json
```

The [example launcher](../../../examples/modules/composition/start.mjs) can also run this query from its own terminal with `--snapshots ./inspections`. Keep the credentials out of screenshots and shell history.

The JSON describes public targets. It includes sidebar entries, registered pages, composer controls, registered Artifacts and Library contributions, selected owners, displaced values, order, conflicts, source paths and the release. `visible` records eligibility in the composition. `mounted` records the public element or a child in the current document. A button's live label can differ from its default while recording. Component state, editor text, private service responses, credentials and React internals stay out of the tree. Source code is the authority for arbitrary component internals.

Read `modules.ui.inspect` first. Pass the current opaque revision and one edit to the `modules.ui.preview` command. A person applies or cancels in the app. A stale revision fails. The older registry retains its own review and undo actions in `modules.inspect`.

```json
[
  { "feature": "controls/waveform", "enabled": true },
  { "target": "composer.button.voice.icon", "owner": "controls/notebook" },
  { "feature": "owned/voice", "enabled": false },
  { "restore": true }
]
```

The second example requires an active notebook feature. Pass `owner: null` for automatic selection. These are separate values for the command's `edit` field.

## Identity and execution

| Layer | Responsibility |
| --- | --- |
| Client SDK | Typed components and operations. A call identifies a source and requested operation. The selected app has no role in the authorization decision. |
| Deployment binding | The operator pins a release and supplies an endpoint, service token, verified scope, expected member, allowed operations by source and an optional transcription route. The [local broker](../../../apps/server/src/module-services.ts) checks the host token route, current policy, release, inventory, identity, operation and limits. It rejects redirects and returns no binding credentials. |
| Provider | The operator installs a reviewed server package against a fixed input, output and capability contract. A provider can call only its declared and approved dependencies through the host. It uses the original principal and a derived request id. A person invoking the provider cannot register another provider. |
| Gateway | A deployment chooses the [Workbench gateway](../../../examples/modules/workbench/gateway.mjs) with its own example ledger or the [AI Gateway binding](../../../examples/modules/composition/den-gateway.mjs). Both implement `gateway.voice@1`. The second uses the member's Den session to obtain a granted audio alias. AI Gateway applies that member's limits and records usage. |

Local development uses `VITE_OPENWORK_MODULES_DEV=1`, a local release and a signed-out workspace. A customer-hosted installation can supply its own authenticated HTTPS operation host. A signed-in installation needs the existing `openworkModules` policy, the matching organization on the approved release and the verified member binding. The [signed-in test](../../../evals/proofs/module-source-managed.proof.test.ts) uses disposable local organization services. It verifies the rejection of a changed principal and a disabled organization feature. A hosted control plane for deploying arbitrary code, multi-tenant execution isolation and workerd are outside this implementation.

The [AI Gateway proof](../../../evals/proofs/module-source-gateway.proof.test.ts) runs the real Den and Gateway services locally. It uses an audio-input Chat Completions route that supports usage accounting, a test upstream and synthetic usage units. The member reaches a one-cent test limit. The second request returns HTTP 429 at the Gateway before any further inference. This keeps the public provider entry unchanged. See the [binding instructions](../../../examples/modules/composition/README.md#run-the-signed-in-ai-gateway-proof) for transport and credential requirements.

The client checks `OPENWORK_UI_RELEASE` and `OPENWORK_UI_DIGEST` at build or Vite startup. The local OpenWork server receives `OPENWORK_UI_SERVICES` privately. Rebuild and restart to change trusted source. Keep the previous approved release for rollback. Per-device choices are scoped to organization, verified identity, workspace, app version, defaults and source digests. A changed release requires renewed composer service selection. An unrelated UI edit preserves an active form. Switching app unmounts the previous page, aborts pending requests, and rejects stale results. A completed write can still exist on the server.

## Product checks

The review uses the native controls and one action per gesture (DESIGN P5 and S6), discloses requested access and keeps unrelated drafts in place (P9 and P11). A failed entry is identified without displaying its private exception (C6). Browser proofs capture the active UI and transitions (P10). The [local proof](../../../evals/proofs/module-source.proof.test.ts) and [organization proof](../../../evals/proofs/module-source-managed.proof.test.ts) are the executable checks.
