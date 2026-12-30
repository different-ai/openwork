# Portable extension backends

**Experimental operator API.** These examples run locally with synthetic accounts. Running them leaves the `openworkModules` flag and live installations unchanged. For the existing alpha, see the [developer guide](../../docs/extensions/overview.mdx).

An extension can expose functions from a Python process, a workerd service or a reviewed TypeScript implementation. The adapters in this guide use [two operations](CONTRACT.md). The host presents the authorized subset to OpenWork through the existing broker. The browser gets named TypeScript methods. Chat gets only the separately approved tools.

If you run a process behind a firewall and only need workspace-scoped JSON checks, use an [outbound computer service](../../docs/extensions/computer-services.mdx) instead. Its connector polls Den over HTTPS. You can change the language or local worker transport, but the connector must still implement the exchange protocol. OpenWork neither starts that process nor chooses a separate media transport for it.

## Run the tests

Use Node 24.24.x and pnpm 11.4.0 with workspace dependencies installed. The Python example uses the standard library. The native worker test looks for the workspace workerd binary or `WORKERD_BIN`. It reports a skip if neither is available.

```sh
pnpm --dir packages/module-host test:backend
```

The optional [Blood notebook](examples/blood/README.md) compiles nine operations to WebAssembly and runs them on workerd. Its separate test command requires Blood, Clang and wasm-ld.

```sh
pnpm --dir packages/module-host test:backend:blood
```

For a quick integration run from the checkout root, use the command below. It starts a disposable Python process, an in-memory SQLite host, a loopback broker and OpenWork's existing MCP server. It calls both functions as a person, reads one meeting through the agent tool and revokes the agent. It also tests the same policy with a Fetcher fixture. The native workerd test runs separately.

```sh
cd packages/module-host/backend
node --test test/office.test.mjs workerd/service-binding.test.mjs
```

## Review before running

From this directory, review [the descriptor](examples/meetings.json) and the operator's [Office policy](examples/office.json). These commands run offline.

```sh
node cli.mjs review examples/meetings.json
node cli.mjs plan examples/meetings.json examples/office.json
```

| Review | Digest | Decision |
| --- | --- | --- |
| `review` | `digest`, also called `descriptorDigest` in a plan | Check the public declarations before generating a client. Both readers are tool candidates. |
| `plan` | `digest` | Check those declarations, organization, installation, service and resource aliases, certified reads, tools and delegate. Only `getMeeting` is granted to the demo agent. |

Review changes before substituting new values. The two digests are not interchangeable. A digest does not authenticate a service. Pin its identity and deployed build separately. Use a new revision when behavior changes and new aliases when the deployment target changes.

To create a standalone TypeScript client from a reviewed declaration, enter the descriptor digest. Replace a local filename with an operator-approved origin to use authenticated discovery. Only the CLI host should have the `OPENWORK_BACKEND_TOKEN` environment variable.

```sh
printf 'Approved descriptor digest > '
read -r descriptor
out="$(mktemp -d)"
node cli.mjs client examples/meetings.json "$descriptor" > "$out/meetings.ts"
```

Import the generated file in the app and give it the member's scoped broker connection. The client validates both arguments and results. It never needs a backend credential. The connection owns authentication, request cancellation and transport.

```ts
import { createClient } from "./meetings"

export async function find(client: Parameters<typeof createClient>[0], signal: AbortSignal) {
  const meetings = createClient(client)
  const [first] = await meetings.searchMeetings({ query: "planning" }, { signal })
  return first ? meetings.getMeeting({ id: first.id }, { signal }) : null
}
```

## Connect a service

A new backend implements [the HTTP contract](CONTRACT.md). See the [Python service and compatibility check](examples/README.md) for the shortest path. It requires no OpenWork runtime. An operator can use the same backend interface with a private [workerd service binding](workerd/README.md). The TypeScript adapter consumes the existing compiler's service metadata and a trusted dispatch function.

```ts
import {
  describeBackend, remoteBackend, workerdBackend, typescriptBackend,
  type Backend,
} from "@openwork/module-host/backend"

// Choose one adapter in operator code. Keep its token out of the browser.
const remote = remoteBackend({ origin, token })
const worker = workerdBackend({ service: env.BACKEND, token: env.TOKEN })
const local = typescriptBackend(reviewedService, revision, dispatch)

async function inspect(backend: Backend, signal: AbortSignal) {
  return describeBackend(backend, { signal })
}
```

The TypeScript adapter translates reviewed metadata. It cannot infer narrower permissions for an individual export than the original service declared. A service with write permissions needs a separate read-only entry before it can offer agents a reader through this adapter. The operator still verifies the source release, supplies dispatch and binds the approved resources. See [the compiled Handoff test](test/typescript.test.mjs).

## Enforce the plan

[Office](examples/office.mjs) is a runnable operator with synthetic grants. It creates an isolated host per installation. An application with real identities needs its own authenticated provisioning path.

1. Validate the proposed descriptor and operator policy with `reviewInstallation`. Keep approval outside the code being reviewed.
2. Call `installBackend(host, plan, approvedDigest, operator)`. It checks the approval again, resolves only operator-owned names and compares live discovery before registering the functions. The client cannot nominate an origin.
3. Provide synchronous `enabled`, resource guards and `authorize` callbacks. Only literal `true` allows access. Use the effective organization and member feature decision, the actor and current record permissions. An unavailable or expired decision must deny. An async refresh belongs outside these callbacks.
4. Issue scoped credentials using **the installed release's** `actions` or `agentActions`, intersected with the rights of the caller and responsible member. Include the fresh activation scope. A plan lists operation names only. Reinstalling the same plan cannot revive an old credential.
5. Pass the scoped agent connection, verified identity and release's `grants` to OpenWork's shared `serveModuleTools` bridge. Revoke credentials when access changes and call `uninstall()` on removal. Disabling a resource guard alone cannot recall a completed effect.

## Boundaries

- The local host owns grants, validation, request tracking and an audit queue. Each backend must protect its own data, credentials, costs, egress and runtime. A guard attests a binding. It cannot confine a remote process. This prototype does not provision storage or route inference into Gateway.
- Discovery shows locally authorized metadata. A call rechecks record policy, descriptor, resource guards and principal. Grant changes block results on recheck. Network cancellation cannot undo an effect. See [request semantics](CONTRACT.md#authorization-and-retries).
- Registry ownership is global within one host. Use separate hosts for the same backend ID in different installations. One plan selects one delegated agent. The multi-scope activation grant cannot use a one-action exact token.
- The Python and Blood examples exercise the local host and MCP bridge. The Blood example also uses SQLite Durable Objects and can optionally query a local model. The examples cover neither managed deployment nor hosted Gateway billing.
