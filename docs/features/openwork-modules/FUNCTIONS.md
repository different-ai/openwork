# Import a server function from a reviewed app

**ALPHA · Experimental.** [OpenWork extensions](README.md) are off by default. [Developer quickstart](../../../packages/docs/extensions/overview.mdx) · [Remote service protocol](REMOTE.md)

[Run the handoff](#run-the-example) · [Client](../../../examples/modules/composition/handoff/client.tsx) · [Server](../../../examples/modules/composition/handoff/server.ts) · [Resource types](../../../packages/module-host/server.d.mts) · [Compose the UI](SOURCE.md)

Use an ordinary named import. In the client entry, a function from the approved server entry becomes a typed asynchronous call. In the server entry, calling a sibling function stays local. The compiler leaves ordinary browser helpers alone too.

```tsx
import { summarize } from "./server"

async function showSummary(id: string) {
  const { summary } = await summarize(id)
  return summary
}
```

## Author a feature

Put `openwork.json` at the feature root. Keep the existing application entry for standalone use. Only the OpenWork build substitutes the transport. For a standalone frontend, keep using its existing transport or pass the imported functions in from an OpenWork entry.

```json
{
  "name": "Briefs",
  "client": "client.tsx",
  "server": "server.ts",
  "permissions": ["storage.read", "models.generate"]
}
```

Use ordinary TypeScript in `server.ts`. Every named value export is public to authorized callers. Keep helpers private or import them from a server-only file. Importing types is fine.

```ts
import { models, storage } from "@openwork/module-host/server"

function clean(text: string) {
  return text.trim()
}

export async function summarize(id: string) {
  const note = await storage.get(id)
  if (typeof note?.value !== "string") throw new Error("Missing note.")
  const reply = await models.generate(clean(note.value))
  return { summary: reply.text, revision: note.revision }
}
```

This short example assumes a stored note. The [complete feature](../../../examples/modules/composition/handoff) also saves one, reads back an attachment, checks the revision before inference and handles retries. The two apps include the same package directory in `apps[].modules`. The build picks up its declared server automatically. List a server-only package under `services`. The deployment format supports both. Keep a legacy default handler object in a separate entry from named server functions. Import the functions from the same package's approved server entry. Review rejects a second package that copies a generated operation into its permissions. A separately operated service can still grant its API to an authenticated client.

For editor types in a workspace, depend on the local `@openwork/module-host` package or use the two `paths` entries in [the example tsconfig](../../../examples/modules/composition/tsconfig.json). This package is private to the repository. The compiler supplies the SDK when reviewing an external folder. The OpenWork app supplies React.

### Show a contribution when the function is available

Use the imported function for discovery too. The host supplies the current source's granted operations. A missing service returns false. The server still checks every request and record. Legacy operation names continue to work.

```tsx
import type { UIState } from "@openwork/ui/modules"
import { summarize } from "./server"

export function sidebar({ user }: UIState) {
  return user.can(summarize) ? { top: { label: "Briefs", href: "@briefs" } } : null
}
```

### Retry one operation

The generated function creates a request ID on each new invocation. To retry a logical change, preserve the original ID and the exact arguments. Use a component lifetime signal to cancel an abandoned request. The host also cancels calls on a workspace or app change.

```ts
import { withRequest } from "@openwork/module-host/rpc"
import { summarize } from "./server"

function runOnce(id: string, signal: AbortSignal) {
  const requestId = crypto.randomUUID()
  const send = withRequest(summarize, { signal, requestId })
  return () => send(id)
}
```

Call the returned function again only to check the same intent. A caller that loses the reply cannot infer whether an effect ran. Conflicting inputs or a changed approval can require reconciliation. A confirmed receipt can be returned after a fresh authorization check. A binding with an uncertain outcome cannot dispatch again without provider evidence. See [the provider recovery contract](../../../packages/module-host/README.md#recovering-a-provider-call).

### What crosses the boundary

- Write `export async function` or `export const name = async ...` in a `.ts` or `.mts` server entry. Explicit named re-exports from local modules are supported. Give each exported function a lower camel case name. Only the declared entry is callable from the client. Importing its private dependency directly fails review.
- Inputs are named arguments. Use string, finite number, boolean, null, finite literals, homogeneous arrays, closed data objects, and unions of these. Type aliases, interfaces, default arguments, optional trailing arguments and optional fields work. Omit missing fields. A void return travels as null and resolves to undefined.
- Review rejects ambiguous names, generics, overloads, rest or destructured parameters, recursive shapes, classes, tuples, functions as data, index signatures, `any` and `unknown`. Narrow general-purpose stored JSON before returning it. Review checks the server with strict host TypeScript settings. Keep running the client project's own typecheck.
- A server exports up to 64 functions of up to 16 parameters each. Review and runtime apply additional shape, array and size limits. The local broker caps the entire HTTP body at 1 MiB. Keep payloads small. A server-side byte array belongs in blob storage.
- Generated metadata includes public function and argument names, fields, literal types, result shapes and tool intent. Treat those as public, including literals inferred from `as const`. Put secrets in operator bindings. Keep private imports and shared browser utilities separate. Checked server dependencies cannot be loaded through a client file alias, raw text or worklet. Code deliberately copied to an unrelated browser file is outside that check.

### Scoped resources

| Import from `@openwork/module-host/server` | Permission | Meaning |
| --- | --- | --- |
| `request()` | The active call | Host request ID, cancellation signal and deadline. The broker derives an ID scoped to the member and installation. |
| `identity()` | `identity.read` | Organization, service installation, member, actor and role. The installation can serve several UI apps. |
| `storage.get(key)`, `storage.list({ after, limit })` | `storage.read` | Read a versioned JSON record or a page ordered by key. |
| `storage.put(key, value, expectedRevision)` | `storage.write` | Create with revision zero or update the version you read. Omit the revision only for an intentional write against the current version. |
| `blobs.get(key)`, `blobs.put(key, bytes, options)` | `blobs.read`, `blobs.write` respectively | Read or save up to 1 MiB of bytes. Options include `contentType` and `expectedRevision`. |
| `models.generate(prompt)` | `models.generate` | Ask the operator's metered text gateway. The original actor needs the gateway grant when this function calls it. |

Storage keys have 1 to 96 characters, start with an ASCII letter or digit, and use letters, digits, underscores, colons or hyphens. Each collection belongs to the organization, module, service installation, member and actor. By default an agent acting for a member has a separate collection. An operator can bind a read-only view of the member's collection to one agent and installation for selected tool functions. The caller remains the agent. `identity().appId` is the server installation, `workspace` in this example. `PageProps.app.id` is the selected interface, `office` or `field`. Switching interfaces confers no access.

A function can read its own staged changes. Write each key once per collection in a request. The host checks revisions and commits the staged record and blob writes with the successful validated result. An invalid response, conflict, cancellation or lost grant before commit rolls them back. An external effect already accepted by a provider can still incur cost. Await every asynchronous operation. A detached model request prevents a successful parent commit while it remains outstanding.

## Operator installation

Review and approve the exact build first. The optional [local service launcher](../../../examples/modules/composition/services.mjs) shows the wiring for an isolated demo. In a separately operated Node service, install the adapter as part of server setup.

```js
import { installFunctions } from "@openwork/module-host/source/server"

const handoff = await installFunctions(host, releaseFolder, approvedDigest, "handoff", {
  permissions: ["identity.read", "storage.read", "storage.write", "blobs.read", "blobs.write", "models.generate"],
  tools: ["countWords"],
})
```

1. Choose a reviewed package and an explicit resource allowlist. The installer fails if any requested capability is missing. It returns `actions`, `dependencies` and `uninstall`. Use the generated action list when constructing the source-to-operation map for the broker. Never put the service token or operator credentials into client code.
2. Register the organization's gateway and its adapter separately. Limit permitted actions at organization, installation, account and short-lived credential layers. Give a principal only the selected functions and dependencies it actually needs. The [gateway example](../../../examples/modules/workbench/gateway.mjs) checks routes, reserves budget, validates receipts and records usage. The hosted voice binding has a different contract from this example text gateway.
3. To make a function available to an agent, mark the declaration with `/** @tool */`, select its exported name in `tools` and grant that operation to the agent. The sample launcher leaves tools disabled. A grant for the word counter works independently of model access. Unselected functions stay out of agent discovery and reject direct agent calls. The [native chat bridge](DEV.md#give-chat-read-only-tools) consumes this inventory using one managed MCP connection. For example, `--grant-tools handoff.readHandoff` exposes the reviewed read and keeps `countWords`, `saveHandoff` and `summarize` out of chat.
4. The host rechecks policy and membership during calls and on receipt replay. An optional synchronous `authorize({ identity, action, name }, input)` can impose additional operator rules. The gateway permission is checked when a model is used. Protect the SQLite database like the source data. It contains records, blobs and results. Policies that inspect a dependent call's inputs can require retaining those inputs with the receipt to authorize replay. The audit stream contains operation metadata and outcomes.
5. Uninstall the functions, revoke the relevant credentials and redeploy the prior approved release to roll back. UI restore only changes the view. It cannot roll back a submitted write.

Each app activation receives its own client transport. Trusted server entries start on installation in typed releases. Request context flows through asynchronous calls. Treat all source as privileged. A same-page React module can reach page data, and Node source shares the operator process. Use external service or process isolation for untrusted code. This implementation supplies no worker sandbox, egress restriction, CPU isolation or managed deployment service. Only the primary OpenWork app currently supplies the generated transport. The separate dashboard has no service connection for these calls.

## Run the example

From the repository root with Node 24.24 and installed workspace dependencies, review the files, identities, generated contract, tool intent and permissions. The following uses a fresh output directory.

```sh
cli=packages/module-host/source/cli.mjs
app=examples/modules/composition
node "$cli" review "$app/functions.json"
printf 'Approved digest > '
read -r digest
release="$(mktemp -d)/handoff"
node "$cli" build "$app/functions.json" --approve "$digest" --out "$release"
node "$app/start.mjs" "$release" --approve "$digest" --demo-model
```

Open the printed local URL in a private browser. Choose **Shift handoff**. Save two sentences and click **Summarize**. The demo model extracts the first sentence locally. It consumes one test cent through the real example ledger. Switch to **Field Sales** and reopen the note. Use **Download text** to read the saved blob. The default database disappears on exit. Use `--database` with a private test file for persistence.

```sh
pnpm check module-functions module-broker
pnpm exec tsc -p examples/modules/composition/tsconfig.json
pnpm evals:e2e module-functions --local
```

The [browser proof](../../../evals/proofs/module-functions.proof.test.ts) saves, summarizes, switches apps twice and verifies revocation. [Service tests](../../../examples/modules/composition/test/functions.test.mjs) cover receipt replay, gateway limits, invalid model responses, stale revisions, tool grants and cancellation.
